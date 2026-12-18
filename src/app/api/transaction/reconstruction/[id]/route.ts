import { NextResponse } from 'next/server'
import { isValidReconstructionId } from '@/lib/reconstruct/record-store'
import { getReconstructionStatus } from '@/lib/reconstruct/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Returns the stored reconstruction record and its status. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  if (!isValidReconstructionId(id)) {
    return NextResponse.json(
      { error: 'INVALID_RECONSTRUCTION_ID', message: 'That is not a valid reconstruction id.' },
      { status: 400 },
    )
  }
  const status = await getReconstructionStatus(id)
  if (!status) {
    return NextResponse.json(
      { error: 'RECONSTRUCTION_NOT_FOUND', message: 'No reconstruction record exists for that id.' },
      { status: 404 },
    )
  }
  return NextResponse.json(status)
}
