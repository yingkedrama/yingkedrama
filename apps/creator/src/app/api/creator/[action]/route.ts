import type { NextRequest } from 'next/server';
import { portal } from '../../../../lib/portal';

export const dynamic = 'force-dynamic';

async function handle(
  request: NextRequest,
  context: { params: Promise<{ action: string }> },
) {
  return portal(request, (await context.params).action);
}

export { handle as GET, handle as POST };
