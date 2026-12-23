/** Shown when live USASpending did not answer and the award came from Mindy's weekly warehouse. Nothing for live data. */
export default function AwardDataSourceNote({ detail }: {
  detail: { dataSource?: string; dataAsOf?: string | null; notInWarehouse?: string[] };
}) {
  if (detail.dataSource !== 'mindy_warehouse') return null;
  return (
    <div className="mt-2 text-[11px] text-amber-300" data-testid="award-warehouse-note">
      USASpending isn’t answering right now, so this is from Mindy’s weekly copy{detail.dataAsOf ? ` (built ${detail.dataAsOf})` : ''}.
      {detail.notInWarehouse?.length ? ` Not included: ${detail.notInWarehouse.join(', ')}.` : ''}
    </div>
  );
}
