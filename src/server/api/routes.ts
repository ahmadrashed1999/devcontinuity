import type { NextRequest } from 'next/server';
import type { RouteAccess } from '@/server/auth/permissions';

export type Handler = (req: NextRequest, m: string[]) => Promise<Response>;
/** [method, pattern, handler, access]. Every route must declare access; dispatch refuses unknown actions. */
export type Route = [string, string, Handler, RouteAccess];
