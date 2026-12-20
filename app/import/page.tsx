import ImportFlow from './ImportFlow'

export default async function Import({
  searchParams,
}: {
  searchParams: Promise<{ wallet?: string }>
}) {
  const { wallet } = await searchParams

  if (wallet === 'Nexo') {
    return <ImportFlow variant="nexo" />
  }

  return (
    <div className="space-y-4">
      <ImportFlow variant="koinly" />
    </div>
  )
}
