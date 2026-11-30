import { Inject, Logger } from '@nestjs/common';
import { ConnectedSocket, MessageBody, SubscribeMessage, WebSocketGateway, type OnGatewayDisconnect, type OnGatewayInit } from '@nestjs/websockets';
import { createHash } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import { EVENTS, joinSchema, leaveSchema, presenceSchema, syncRequestSchema, updateSchema, type Peer } from '@docs/shared/protocol/events';
import { ipBucket, resolveClientIp, type TrustedProxies } from '../../common/client-ip';
import type { Clock } from '../../common/clock';
import { TOKENS } from '../../common/tokens';
import type { ApiEnv } from '../../config/env.schema';
import type { AuthService } from '../auth/domain/auth-service';
import type { Limiter } from '../limits/limiter';
import { perWindow } from '../limits/token-bucket';
import type { Hub } from './domain/hub';
import { roomOf, sessionRoom } from './domain/hub';
import type { SyncService } from './domain/sync-service';

export type SocketData = { userId: string; name: string; token: string; checkedAt: number; tabIds: Map<string, string>; cursor: Peer['cursor']; budget: { tokens: number; at: number } };
const SESSION_RECHECK_MS = 30_000;
const SWEEP_MS = 10_000;
const MAX_ROOMS_PER_SOCKET = 20;

const colorOf = (userId: string): string => `#${createHash('sha1').update(userId).digest('hex').slice(0, 6)}`;
const bad = (code: string, message: string) => ({ ok: false as const, code, message });

@WebSocketGateway({ path: '/socket.io', transports: ['websocket'], serveClient: false })
export class SyncGateway implements OnGatewayInit, OnGatewayDisconnect {
  private readonly logger = new Logger('SyncGateway');

  constructor(
    @Inject(TOKENS.SYNC) private readonly sync: SyncService,
    @Inject(TOKENS.HUB) private readonly hub: Hub,
    @Inject(TOKENS.AUTH) private readonly auth: AuthService,
    @Inject(TOKENS.ENV) private readonly env: ApiEnv,
    @Inject(TOKENS.LIMITER) private readonly limiter: Limiter,
    @Inject(TOKENS.TRUSTED_PROXIES) private readonly proxies: TrustedProxies,
    @Inject(TOKENS.CLOCK) private readonly clock: Clock,
  ) {}

  afterInit(server: Server): void {
    this.hub.attach(server);
    // a socket that only listens must not outlive its access token either
    setInterval(() => void this.sweep(server), SWEEP_MS).unref();
    server.use((socket, next) => {
      void this.authenticate(socket).then(
        () => next(),
        (e: unknown) => next(Object.assign(new Error('handshake refused'), { data: { code: e instanceof Error ? e.message : 'UNAUTHENTICATED' } })),
      );
    });
  }

  private async authenticate(socket: Socket): Promise<void> {
    const ip = resolveClientIp({ socketAddress: socket.handshake.address, forwardedFor: socket.handshake.headers['x-forwarded-for'] }, this.proxies);
    const gate = await this.limiter.consume(`ws:ip:${ipBucket(ip)}`, perWindow(this.env.IP_LIMIT_WS_HANDSHAKE_PER_MIN, 60));
    if (!gate.allowed) throw new Error('RATE_LIMITED');
    const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
    if (typeof token !== 'string' || token.length > 4096) throw new Error('UNAUTHENTICATED');
    const user = await this.auth.authenticate(token);
    if (!user.ok) throw new Error(user.error.code);
    const data: SocketData = { userId: user.value.id, name: user.value.name, token, checkedAt: this.clock.now().getTime(), tabIds: new Map(), cursor: null, budget: { tokens: 60, at: Date.now() } };
    socket.data = data;
    await socket.join([`user:${user.value.id}`, sessionRoom(user.value.sessionId)]); // notifications; the end of the session
  }

  private async sweep(server: Server): Promise<void> {
    for (const socket of server.sockets.sockets.values()) await this.session(socket).catch(() => undefined); // database away: try again next time
  }

  /** Every call re-proves the session now and then, so a logout or password reset ends live sockets too. */
  private async session(socket: Socket): Promise<SocketData | undefined> {
    const data = socket.data as SocketData;
    if (this.clock.now().getTime() - data.checkedAt > SESSION_RECHECK_MS) {
      const again = await this.auth.authenticate(data.token);
      if (!again.ok) {
        socket.disconnect(true);
        return undefined;
      }
      data.checkedAt = this.clock.now().getTime();
    }
    return data;
  }

  /** A small per-connection budget for non-edit messages: floods are throttled without touching other users. */
  private spend(data: SocketData, cost = 1): boolean {
    const now = Date.now();
    data.budget.tokens = Math.min(60, data.budget.tokens + ((now - data.budget.at) / 1000) * 30);
    data.budget.at = now;
    if (data.budget.tokens < cost) return false;
    data.budget.tokens -= cost;
    return true;
  }

  /** A handler must always answer: an exception would leave the client waiting for an ack forever. */
  private async guarded<T>(event: string, fn: () => Promise<T>): Promise<T | ReturnType<typeof bad>> {
    try {
      return await fn();
    } catch (e) {
      this.logger.error(`${event} failed: ${e instanceof Error ? `${e.name}: ${e.message}` : 'unknown error'}`);
      return bad('INTERNAL', 'Something went wrong on our side');
    }
  }

  @SubscribeMessage(EVENTS.join)
  join(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    return this.guarded('join', () => this.doJoin(socket, body));
  }

  @SubscribeMessage(EVENTS.update)
  update(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    return this.guarded('update', () => this.doUpdate(socket, body));
  }

  @SubscribeMessage(EVENTS.sync)
  syncFrom(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    return this.guarded('sync', () => this.doSync(socket, body));
  }

  @SubscribeMessage(EVENTS.presence)
  presence(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    return this.guarded('presence', () => this.doPresence(socket, body));
  }

  private async doJoin(socket: Socket, body: unknown) {
    const data = await this.session(socket);
    if (!data) return bad('TOKEN_EXPIRED', 'Please sign in again');
    if (!this.spend(data, 3)) return bad('RATE_LIMITED', 'Too many messages');
    const p = joinSchema.safeParse(body);
    if (!p.success) return bad('VALIDATION_FAILED', 'Invalid join request');
    if (socket.rooms.size > MAX_ROOMS_PER_SOCKET) return bad('FORBIDDEN', 'Too many open documents');
    const auth = await this.sync.authorizeJoin({ id: data.userId }, p.data);
    if (!auth.ok) return bad(auth.error.code, auth.error.message);
    await socket.join(roomOf(p.data.docId)); // join first, then read: nothing committed in between can be missed
    data.tabIds.set(p.data.docId, p.data.tabId);
    const [caught, epoch] = await Promise.all([this.sync.catchUp(p.data.docId, p.data.lastSeq), this.sync.epochOf(p.data.docId)]);
    const peers = await this.peers(p.data.docId);
    socket.to(roomOf(p.data.docId)).emit(EVENTS.presence, { docId: p.data.docId, peer: this.peerOf(socket, data) });
    return { ok: true as const, docId: p.data.docId, ...auth.value, epoch, ...caught, peers };
  }

  @SubscribeMessage(EVENTS.leave)
  async leave(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    const p = leaveSchema.safeParse(body);
    if (!p.success) return bad('VALIDATION_FAILED', 'Invalid request');
    await socket.leave(roomOf(p.data.docId));
    socket.to(roomOf(p.data.docId)).emit(EVENTS.left, { docId: p.data.docId, socketId: socket.id });
    return { ok: true as const };
  }

  private async doUpdate(socket: Socket, body: unknown) {
    const data = await this.session(socket);
    if (!data) return bad('TOKEN_EXPIRED', 'Please sign in again');
    const p = updateSchema.safeParse(body);
    if (!p.success) return bad('VALIDATION_FAILED', 'Invalid update message');
    if (!socket.rooms.has(roomOf(p.data.docId))) return bad('FORBIDDEN', 'Join the document first');
    const tabId = data.tabIds.get(p.data.docId);
    if (!tabId) return bad('FORBIDDEN', 'Join the document first');
    const result = await this.sync.submit({ docId: p.data.docId, userId: data.userId, tabId, clientUpdateId: p.data.clientUpdateId, update: p.data.update, abandoned: p.data.abandoned });
    return { clientUpdateId: p.data.clientUpdateId, ...result };
  }

  private async doSync(socket: Socket, body: unknown) {
    const data = await this.session(socket);
    if (!data) return bad('TOKEN_EXPIRED', 'Please sign in again');
    if (!this.spend(data, 2)) return bad('RATE_LIMITED', 'Too many messages');
    const p = syncRequestSchema.safeParse(body);
    if (!p.success) return bad('VALIDATION_FAILED', 'Invalid sync request');
    if (!socket.rooms.has(roomOf(p.data.docId))) return bad('FORBIDDEN', 'Join the document first');
    const r = await this.sync.read({ id: data.userId }, p.data.docId, p.data.fromSeq);
    return r.ok ? { ok: true as const, docId: p.data.docId, ...r.value } : bad(r.error.code, r.error.message);
  }

  private async doPresence(socket: Socket, body: unknown) {
    const data = await this.session(socket);
    if (!data) return bad('TOKEN_EXPIRED', 'Please sign in again');
    if (!this.spend(data)) return bad('RATE_LIMITED', 'Too many messages');
    const p = presenceSchema.safeParse(body);
    if (!p.success) return bad('VALIDATION_FAILED', 'Invalid presence message');
    if (!socket.rooms.has(roomOf(p.data.docId))) return bad('FORBIDDEN', 'Join the document first');
    data.cursor = p.data.cursor;
    socket.to(roomOf(p.data.docId)).emit(EVENTS.presence, { docId: p.data.docId, peer: this.peerOf(socket, data) });
    return { ok: true as const };
  }

  handleDisconnect(socket: Socket): void {
    for (const room of socket.rooms) {
      if (room.startsWith('doc:')) socket.to(room).emit(EVENTS.left, { docId: room.slice(4), socketId: socket.id });
    }
  }

  private peerOf(socket: Socket, data: SocketData): Peer {
    return { socketId: socket.id, userId: data.userId, name: data.name, color: colorOf(data.userId), cursor: data.cursor };
  }

  private async peers(docId: string): Promise<Peer[]> {
    const members = await this.hub.members(docId);
    return members.map((m) => ({ socketId: m.id, userId: m.data.userId, name: m.data.name, color: colorOf(m.data.userId), cursor: m.data.cursor }));
  }
}
