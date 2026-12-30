// The limits are where rounding reaches the next unit: $999,999 is "$1M", not "$1000K".
export function formatAmount(amountUsd: number) {
  return amountUsd >= 999.95e6 ? `$${+(amountUsd / 1e9).toFixed(2)}B`
    : amountUsd >= 999.5e3 ? `$${+(amountUsd / 1e6).toFixed(1)}M`
    : `$${Math.round(amountUsd / 1e3)}K`;
}
