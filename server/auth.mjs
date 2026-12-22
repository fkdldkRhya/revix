import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export const hashToken = (token) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
// 헷갈리는 글자(0/O, 1/l/I)를 뺀 임시 비밀번호.
export const temporaryPassword = () => Array.from(randomBytes(12), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await derive(password.normalize('NFC'), salt, 32, COST);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

const DUMMY = `scrypt$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(32).toString('base64')}`;

// 없는 아이디여도 같은 시간을 쓰게 해서, 응답 속도로 아이디가 있는지 알아내지 못하게 한다.
export async function verifyPassword(password, stored) {
  const [, salt, expected] = (stored ?? DUMMY).split('$');
  const key = await derive(password.normalize('NFC'), Buffer.from(salt, 'base64'), 32, COST);
  return timingSafeEqual(key, Buffer.from(expected, 'base64')) && !!stored;
}

// 일정 시간 안에 실패가 쌓이면 잠시 막는다.
export function createLimiter(windowMs = 5 * 60 * 1000) {
  const failures = new Map();
  const live = (key) => {
    const entry = failures.get(key);
    if (entry && entry.until <= Date.now()) failures.delete(key);
    return failures.get(key);
  };
  return {
    blocked: (rules) => rules.some(([key, max]) => (live(key)?.count ?? 0) >= max),
    fail(rules) {
      if (failures.size > 5000) for (const key of failures.keys()) live(key);
      for (const [key] of rules) {
        const entry = live(key) ?? { count: 0, until: Date.now() + windowMs };
        entry.count += 1;
        failures.set(key, entry);
      }
    },
    clear: (key) => failures.delete(key),
  };
}
