import 'server-only';
import {cookies} from 'next/headers';

// Verify the opaque cookie with the same backend that authorizes mutations.
// Return only the role; never pass credentials or wallet data into page props.
export async function currentRole(): Promise<'admin' | 'voter' | null> {
  const token = (await cookies()).get('vl_session')?.value;
  if (!token) return null;
  try {
    const internal = process.env.VOTELEDGER_INTERNAL_TOKEN;
    if (!internal) return null;
    const response = await fetch(`http://127.0.0.1:${process.env.API_PORT || 4100}/auth/me`, {
      headers: {'X-VoteLedger-Internal': internal, Cookie: `vl_session=${token}`},
      cache: 'no-store', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return null;
    const {user} = await response.json();
    return user?.role === 'admin' || user?.role === 'voter' ? user.role : null;
  } catch {
    return null;
  }
}
