import type { NextRequest } from 'next/server';
import { portal } from '../../../../../lib/portal';

export const dynamic = 'force-dynamic';

async function handle(
  request: NextRequest,
  context: { params: Promise<{ segments: string[] }> },
) {
  return portal(request, 'studio/' + (await context.params).segments.join('/'));
}

export { handle as GET, handle as POST, handle as PATCH };
