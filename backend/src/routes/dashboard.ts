import { Router, Response } from 'express';
import { getPool, sql } from '../config/db';
import { AuthRequest } from '../middleware/auth';
import { SPEND_AMOUNT, INCOME_AMOUNT, NET_SPEND, SPENDING_FILTER } from '../config/spending';

const router = Router();

// Tracked-category spend/count that nets out reversals & refunds: a purchase
// (debit) adds, a reversal (credit) subtracts, so a reversed charge cancels
// itself in both the dollar total and the count. Safe to interpolate — no user input.
const TRACK_AMT = `(CASE WHEN t.type = 'debit' THEN t.amount ELSE -t.amount END)`;
const TRACK_CNT = `(CASE WHEN t.type = 'debit' THEN 1 ELSE -1 END)`;

router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const pool = getPool();
    const userId = req.userId;
    const now = new Date();
    const startOfMonth   = new Date(now.getFullYear(), now.getMonth(), 1);
    // Exclusive upper bound so "this month" is the current calendar month only —
    // a transaction dated in a future month (e.g. a paycheck that posts on the 1st)
    // must not leak into this month's income/spending totals.
    const startOfNextMo  = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const startOfLastMo  = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const endOfLastMo    = new Date(now.getFullYear(), now.getMonth(), 0);
    const startOfYear    = new Date(now.getFullYear(), 0, 1);

    const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    // Which category the user picked to spotlight on the dashboard (null = none).
    const trackedRow = await pool.request()
      .input('u', sql.Int, userId)
      .query(`SELECT setting_value FROM app_settings WHERE user_id = @u AND setting_key = 'tracked_category'`);
    const trackedCategory = (trackedRow.recordset[0] as { setting_value: string } | undefined)?.setting_value || null;

    const [currentMo, lastMo, categories, trend, topMerchants, tracker, allocated, anomalyRows, refunds, savingsCatRes] = await Promise.all([
      pool.request()
        .input('userId', sql.Int, userId)
        .input('start', sql.Date, startOfMonth)
        .input('end',   sql.Date, startOfNextMo)
        .query(`
          SELECT
            SUM(${SPEND_AMOUNT})  AS totalSpending,
            SUM(${INCOME_AMOUNT}) AS totalIncome
          FROM transactions t
          LEFT JOIN categories c ON t.category_id = c.id
          -- A reimbursement linked to an expense is counted in the EXPENSE's month
          -- (COALESCE(et.date, t.date)) so a payback that posted in another month
          -- still nets against the purchase — matching the per-transaction view.
          LEFT JOIN transactions et ON et.id = t.reimburses_transaction_id AND et.user_id = @userId
          WHERE t.user_id = @userId AND COALESCE(et.date, t.date) >= @start AND COALESCE(et.date, t.date) < @end
        `),

      pool.request()
        .input('userId', sql.Int, userId)
        .input('start', sql.Date, startOfLastMo)
        .input('end',   sql.Date, endOfLastMo)
        .query(`
          SELECT SUM(${SPEND_AMOUNT}) AS totalSpending
          FROM transactions t
          LEFT JOIN categories c ON t.category_id = c.id
          LEFT JOIN transactions et ON et.id = t.reimburses_transaction_id AND et.user_id = @userId
          WHERE t.user_id = @userId AND COALESCE(et.date, t.date) BETWEEN @start AND @end
        `),

      pool.request()
        .input('userId', sql.Int, userId)
        .input('start', sql.Date, startOfMonth)
        .input('end',   sql.Date, startOfNextMo)
        .query(`
          -- A reimbursement linked to a specific expense is attributed to THAT
          -- expense's category AND month (via reimburses_transaction_id), so e.g.
          -- rent shows net of a roommate's payback ($1,886.27 − $1,250 = $636.27)
          -- even if the payback posted a different month. Unlinked rows keep their
          -- own category and date.
          SELECT COALESCE(ec.name, c.name) AS category, SUM(${NET_SPEND}) AS total
          FROM transactions t
          JOIN categories c ON t.category_id = c.id
          LEFT JOIN transactions et ON et.id = t.reimburses_transaction_id AND et.user_id = @userId
          LEFT JOIN categories   ec ON ec.id = et.category_id
          WHERE t.user_id = @userId AND COALESCE(et.date, t.date) >= @start AND COALESCE(et.date, t.date) < @end AND ${SPENDING_FILTER}
          GROUP BY COALESCE(ec.name, c.name) HAVING SUM(${NET_SPEND}) > 0 ORDER BY total DESC
        `),

      pool.request()
        .input('userId', sql.Int, userId)
        .input('end',   sql.Date, startOfNextMo)
        .query(`
        SELECT
          FORMAT(COALESCE(et.date, t.date),'MMM')     AS month,
          FORMAT(COALESCE(et.date, t.date),'yyyy-MM') AS monthKey,
          SUM(${SPEND_AMOUNT})  AS spending,
          SUM(${INCOME_AMOUNT}) AS income
        FROM transactions t
        LEFT JOIN categories c ON t.category_id = c.id
        -- Linked reimbursements roll into the expense's month so a payback nets
        -- against the purchase in the right column.
        LEFT JOIN transactions et ON et.id = t.reimburses_transaction_id AND et.user_id = @userId
        WHERE t.user_id = @userId
          AND COALESCE(et.date, t.date) >= DATEADD(MONTH,-5,DATEFROMPARTS(YEAR(GETDATE()),MONTH(GETDATE()),1))
          AND COALESCE(et.date, t.date) < @end
        GROUP BY FORMAT(COALESCE(et.date, t.date),'MMM'), FORMAT(COALESCE(et.date, t.date),'yyyy-MM')
        ORDER BY monthKey
      `),

      pool.request()
        .input('userId', sql.Int, userId)
        .input('start', sql.Date, startOfMonth)
        .input('end',   sql.Date, startOfNextMo)
        .query(`
          -- Linked reimbursements roll into the expense's merchant + month, so a
          -- payback nets against the merchant you actually spent at (e.g. Costco),
          -- not the person who paid you back.
          SELECT TOP 5 COALESCE(et.merchant, t.merchant) AS merchant, SUM(${NET_SPEND}) AS total, COUNT(*) AS txCount
          FROM transactions t
          LEFT JOIN categories c ON t.category_id = c.id
          LEFT JOIN transactions et ON et.id = t.reimburses_transaction_id AND et.user_id = @userId
          WHERE t.user_id = @userId AND COALESCE(et.date, t.date) >= @start AND COALESCE(et.date, t.date) < @end
            AND COALESCE(et.merchant, t.merchant) IS NOT NULL AND COALESCE(et.merchant, t.merchant) != ''
            AND ${SPENDING_FILTER}
          GROUP BY COALESCE(et.merchant, t.merchant) HAVING SUM(${NET_SPEND}) > 0 ORDER BY total DESC
        `),

      // Spotlight one category the user chose to track (via Settings dropdown on
      // the dashboard tile). @tracked = NULL matches nothing → all-zero row, and
      // we return tracker:null below so the tile prompts them to pick one.
      pool.request()
        .input('userId', sql.Int, userId)
        .input('monthStart', sql.Date, startOfMonth)
        .input('yearStart', sql.Date, startOfYear)
        .input('tracked', sql.NVarChar(100), trackedCategory)
        .query(`
          SELECT
            ISNULL(SUM(CASE WHEN t.date >= @monthStart THEN ${TRACK_AMT} ELSE 0 END), 0) AS monthTotal,
            ISNULL(SUM(CASE WHEN t.date >= @monthStart THEN ${TRACK_CNT} ELSE 0 END), 0) AS monthTxCount,
            ISNULL(SUM(${TRACK_AMT}), 0) AS yearTotal
          FROM transactions t JOIN categories c ON t.category_id = c.id
          WHERE t.user_id = @userId AND t.date >= @yearStart AND c.name = @tracked
        `),

      // How much of this month's net savings has been allocated into savings goals.
      pool.request()
        .input('userId', sql.Int, userId)
        .input('mk', sql.Char(7), monthKey)
        .query(`
          SELECT ISNULL(SUM(amount), 0) AS allocated
          FROM savings_contributions WHERE user_id = @userId AND month_key = @mk
        `),

      // Anomaly detection: last-7-day spend per category vs the prior 12 weeks'
      // weekly average, to flag categories spiking this week.
      pool.request()
        .input('userId', sql.Int, userId)
        .query(`
          SELECT c.name AS category, c.color, c.icon,
            SUM(CASE WHEN t.date >= DATEADD(DAY,-7,CAST(GETDATE() AS DATE)) THEN ${NET_SPEND} ELSE 0 END) AS recent,
            SUM(CASE WHEN t.date <  DATEADD(DAY,-7,CAST(GETDATE() AS DATE)) THEN ${NET_SPEND} ELSE 0 END) AS base84
          FROM transactions t JOIN categories c ON t.category_id = c.id
          WHERE t.user_id = @userId
            AND t.date >= DATEADD(DAY,-91,CAST(GETDATE() AS DATE))
            AND ${SPENDING_FILTER}
          GROUP BY c.name, c.color, c.icon
        `),

      // Money-back that reduced spending (never income): merchant/tax Refunds and
      // person-to-person Reimbursements. Surfaced so the spending reduction is
      // visible instead of silently baked in.
      pool.request()
        .input('userId', sql.Int, userId)
        .input('monthStart', sql.Date, startOfMonth)
        .input('yearStart', sql.Date, startOfYear)
        .query(`
          SELECT
            ISNULL(SUM(CASE WHEN c.name='Refund'        AND t.type='credit' AND t.date >= @monthStart THEN t.amount ELSE 0 END), 0) AS monthRefunds,
            ISNULL(SUM(CASE WHEN c.name='Refund'        AND t.type='credit' THEN t.amount ELSE 0 END), 0)                          AS ytdRefunds,
            ISNULL(SUM(CASE WHEN c.name='Reimbursement' AND t.type='credit' AND t.date >= @monthStart THEN t.amount ELSE 0 END), 0) AS monthReimb,
            ISNULL(SUM(CASE WHEN c.name='Reimbursement' AND t.type='credit' THEN t.amount ELSE 0 END), 0)                          AS ytdReimb,
            ISNULL(SUM(CASE WHEN c.name='Credit Card Payment' AND t.type='debit' AND t.date >= @monthStart THEN t.amount ELSE 0 END), 0) AS monthCardPmt,
            ISNULL(SUM(CASE WHEN c.name='Credit Card Payment' AND t.type='debit' THEN t.amount ELSE 0 END), 0)                          AS ytdCardPmt
          FROM transactions t JOIN categories c ON c.id = t.category_id
          WHERE t.user_id = @userId AND c.name IN ('Refund','Reimbursement','Credit Card Payment') AND t.date >= @yearStart
        `),

      // How much was ADDED to savings THIS MONTH — gross deposits (credits) landing
      // in a savings-type account. Read from the account itself (not the 'Savings'
      // category) so a mis-categorized transfer leg can't cancel out a deposit.
      pool.request()
        .input('userId', sql.Int, userId)
        .input('monthStart', sql.Date, startOfMonth)
        .input('monthEnd',   sql.Date, startOfNextMo)
        .query(`
          SELECT ISNULL(SUM(CASE WHEN t.type = 'credit' THEN t.amount ELSE 0 END), 0) AS savedThisMonth
          FROM transactions t JOIN accounts a ON a.id = t.account_id
          WHERE t.user_id = @userId AND a.type = 'savings' AND t.date >= @monthStart AND t.date < @monthEnd
        `),
    ]);

    const s = currentMo.recordset[0] as { totalSpending: number; totalIncome: number } | undefined;
    const spending    = s?.totalSpending ?? 0;
    const income      = s?.totalIncome   ?? 0;
    const savings     = income - spending;
    const savingsRate = income > 0 ? (savings / income) * 100 : 0;
    const prevSpend   = (lastMo.recordset[0] as { totalSpending: number } | undefined)?.totalSpending ?? 0;
    const trk         = tracker.recordset[0] as { monthTotal: number; monthTxCount: number; yearTotal: number } | undefined;
    const allocatedToGoals = Number((allocated.recordset[0] as { allocated: number } | undefined)?.allocated ?? 0);
    const refundRow   = refunds.recordset[0] as { monthRefunds: number; ytdRefunds: number; monthReimb: number; ytdReimb: number; monthCardPmt: number; ytdCardPmt: number } | undefined;
    const savedThisMonth = Number((savingsCatRes.recordset[0] as { savedThisMonth: number } | undefined)?.savedThisMonth ?? 0);

    // Flag categories where this week's spend is well above the prior 12-week
    // weekly average (and meaningful in dollars), so the dashboard can warn.
    type AnomalyRow = { category: string; color: string | null; icon: string | null; recent: number; base84: number };
    const anomalies = (anomalyRows.recordset as AnomalyRow[])
      .map((r) => {
        const recent = Number(r.recent);
        const avgWeek = Number(r.base84) / 12; // 84 days ≈ 12 weeks
        return { category: r.category, color: r.color, icon: r.icon, thisWeek: recent, avgWeek,
                 ratio: avgWeek > 0 ? recent / avgWeek : 0 };
      })
      // Needs real history, a spike of ≥2.5×, and at least $40 so tiny categories don't nag.
      .filter((a) => a.avgWeek > 0 && a.thisWeek >= 40 && a.ratio >= 2.5)
      .sort((a, b) => b.ratio - a.ratio)
      .slice(0, 3)
      .map((a) => ({ ...a, thisWeek: Math.round(a.thisWeek * 100) / 100, avgWeek: Math.round(a.avgWeek * 100) / 100,
                     ratio: Math.round(a.ratio * 10) / 10 }));

    res.json({
      totalSpending:          spending,
      totalIncome:            income,
      netSavings:             savings,
      savingsRate,
      // Net Savings itself is untouched; this just reports how much of it is still
      // free to put into savings goals (drives the dashboard's "unallocated" hint).
      allocatedToGoals,
      unallocatedSavings:     Math.max(0, savings - allocatedToGoals),
      savedThisMonth,
      refundsThisMonth:       Number(refundRow?.monthRefunds ?? 0),
      refundsYtd:             Number(refundRow?.ytdRefunds ?? 0),
      reimbursementsThisMonth: Number(refundRow?.monthReimb ?? 0),
      reimbursementsYtd:      Number(refundRow?.ytdReimb ?? 0),
      cardPaymentsThisMonth:  Number(refundRow?.monthCardPmt ?? 0),
      cardPaymentsYtd:        Number(refundRow?.ytdCardPmt ?? 0),
      previousMonthSpending:  prevSpend,
      categoryBreakdown:      categories.recordset,
      monthlyTrend:           trend.recordset,
      topMerchants:           topMerchants.recordset,
      // The user-chosen spotlight category (null until they pick one).
      tracker: trackedCategory ? {
        category: trackedCategory,
        month:    Number(trk?.monthTotal ?? 0),
        count:    Number(trk?.monthTxCount ?? 0),
        ytd:      Number(trk?.yearTotal ?? 0),
      } : null,
      anomalies,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load dashboard data' });
  }
});

export default router;
