import { hasFactor, requireSession } from '@/lib/auth'
import { SecurityForm } from './security-form'

export default async function SecurityPage() {
  const session = await requireSession()
  return <SecurityForm username={session.sub} initial={hasFactor(session.sub)} />
}
