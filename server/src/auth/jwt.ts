import jwt, { SignOptions } from 'jsonwebtoken';
import { UserRole } from '../types';

export interface TokenPayload {
  sub: string;
  role: UserRole;
  email: string;
}

export function signToken(
  payload: TokenPayload,
  secret: string,
  expiresIn: string
): string {
  const options: SignOptions = { expiresIn: expiresIn as SignOptions['expiresIn'] };
  return jwt.sign(payload, secret, options);
}

export function verifyToken(token: string, secret: string): TokenPayload {
  const decoded = jwt.verify(token, secret);
  if (!decoded || typeof decoded === 'string' || typeof decoded.sub !== 'string') {
    throw new Error('Invalid token payload');
  }
  return {
    sub: decoded.sub,
    role: decoded.role === 'admin' ? 'admin' : 'fan',
    email: typeof decoded.email === 'string' ? decoded.email : ''
  };
}
