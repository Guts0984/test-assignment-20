import { CreateBucketCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export type Storage = {
  readonly ensureBucket: () => Promise<void>;
  readonly put: (key: string, body: Uint8Array, contentType: string) => Promise<void>;
  readonly get: (key: string) => Promise<Uint8Array>;
};

export const createStorage = (opts: { endpoint: string; region: string; bucket: string; accessKey: string; secretKey: string }): Storage => {
  const s3 = new S3Client({ endpoint: opts.endpoint, region: opts.region, forcePathStyle: true, credentials: { accessKeyId: opts.accessKey, secretAccessKey: opts.secretKey } });
  return {
    ensureBucket: async () => {
      try {
        await s3.send(new HeadBucketCommand({ Bucket: opts.bucket }));
      } catch {
        await s3.send(new CreateBucketCommand({ Bucket: opts.bucket })).catch(() => undefined); // another process may have created it first
      }
    },
    put: async (key, body, contentType) => void (await s3.send(new PutObjectCommand({ Bucket: opts.bucket, Key: key, Body: body, ContentType: contentType }))),
    get: async (key) => {
      const r = await s3.send(new GetObjectCommand({ Bucket: opts.bucket, Key: key }));
      return r.Body ? await r.Body.transformToByteArray() : new Uint8Array();
    },
  };
};
