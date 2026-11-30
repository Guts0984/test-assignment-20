/** Names of the env variables that carry every rate/size limit (ASSIGNMENT "Лимиты"). */
export const REQUIRED_LIMIT_VARS = [
  'LIMIT_UPDATES_PER_SEC',
  'LIMIT_UPDATES_BURST',
  'LIMIT_UPDATE_MAX_BYTES',
  'LIMIT_LOGIN_PER_ACCOUNT_IP',
  'LIMIT_LOGIN_WINDOW_SEC',
  'LIMIT_REGISTER_PER_HOUR',
  'LIMIT_INVITES_PER_HOUR',
] as const;

export const IP_LIMIT_VARS = [
  'IP_LIMIT_LOGIN_PER_MIN',
  'IP_LIMIT_PASSWORD_RESET_PER_HOUR',
  'IP_LIMIT_UPLOAD_PER_MIN',
  'IP_LIMIT_SEARCH_PER_MIN',
  'IP_LIMIT_EXPORT_PER_HOUR',
  'IP_LIMIT_WS_HANDSHAKE_PER_MIN',
] as const;

export type RequiredLimitVar = (typeof REQUIRED_LIMIT_VARS)[number];
export type IpLimitVar = (typeof IP_LIMIT_VARS)[number];
