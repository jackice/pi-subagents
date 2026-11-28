import { lstatSync } from 'node:fs';

export class PeerAuthError extends Error {
  code = 'PEER_AUTH_FAILED';
  constructor(message: string) {
    super(message);
    this.name = 'PeerAuthError';
  }
}

export function assertPrivateSocket(socketPath: string, uid = process.getuid?.()): void {
  if (uid === undefined) throw new PeerAuthError('OS uid is unavailable');
  let stat;
  try {
    stat = lstatSync(socketPath);
  } catch (error) {
    throw new PeerAuthError(`socket is unavailable: ${String(error)}`);
  }
  if (!stat.isSocket()) throw new PeerAuthError('path is not a socket');
  if (stat.uid !== uid) throw new PeerAuthError('socket owner does not match the current uid');
  if ((stat.mode & 0o077) !== 0) throw new PeerAuthError('socket must not be group/other accessible');
}
