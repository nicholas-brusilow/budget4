"""Shared SQL that expands month-spread transactions into monthly installments.

A transaction is considered *spread* when either ``spread_day`` is set or
``month_spread > 1`` (the latter keeps older rows working). Each spread
transaction produces one row per month, placed on ``spread_day`` of that month
(clamped to the month's last day). Non-spread transactions produce exactly one
row unchanged.
"""

# Emits one row per displayed transaction/installment. Callers can wrap this in
# ``SELECT ... FROM (<this>) x`` and filter/sort on ``x.*``.
SPREAD_SELECT_SQL = """
SELECT
    CASE
        WHEN s.is_spread THEN
            (date_trunc('month', t.date::timestamp)
             + make_interval(months => gs.i))::date
            + (LEAST(
                   s.day_of_month,
                   EXTRACT(
                       DAY FROM (date_trunc('month', t.date::timestamp)
                                 + make_interval(months => gs.i + 1)
                                 - interval '1 day')
                   )::int
               ) - 1)
        ELSE t.date
    END AS date,
    CASE
        WHEN s.is_spread AND s.n_months > 1 THEN
            t.description || ' \u2014 Installment '
            || (gs.i + 1)::text || ' of ' || s.n_months::text
        ELSE t.description
    END AS description,
    t.id AS tx_id,
    t.account AS account,
    t.category AS category,
    t.necessity_level AS necessity_level,
    t.ignore AS ignore,
    t.data_source AS data_source,
    t.dedup_key AS dedup_key,
    t.month_spread AS month_spread,
    t.spread_day AS spread_day,
    s.is_spread AS is_spread,
    CASE
        WHEN s.is_spread THEN
            CASE
                -- Round every installment to cents and absorb the rounding
                -- residual in the final installment so components sum back
                -- to the original amount exactly.
                WHEN gs.i = s.n_months - 1 THEN
                    t.amount
                    - ROUND(t.amount / s.n_months, 2) * (s.n_months - 1)
                ELSE ROUND(t.amount / s.n_months, 2)
            END
        ELSE t.amount
    END AS amount,
    gs.i AS installment,
    s.n_months AS installment_count
FROM transactions t
CROSS JOIN LATERAL (
    SELECT
        (t.spread_day IS NOT NULL OR t.month_spread > 1) AS is_spread,
        CASE
            WHEN (t.spread_day IS NOT NULL OR t.month_spread > 1)
            THEN GREATEST(t.month_spread, 1)
            ELSE 1
        END AS n_months,
        COALESCE(t.spread_day, 1) AS day_of_month
) s
CROSS JOIN LATERAL generate_series(0, s.n_months - 1) AS gs(i)
"""
