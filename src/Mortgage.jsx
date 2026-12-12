import React, { useState, useMemo, useEffect, useId, useRef, useCallback } from 'react';
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  Cell,
} from 'recharts';

const VIEW_LABELS = {
  overview: 'Summary',
  payments: 'Monthly Payments',
  costs: 'Total Costs',
  equity: 'Equity',
  amortization: 'Year-by-Year',
};

const VIEW_KEYS = Object.keys(VIEW_LABELS);

const BASE_SCENARIOS = [
  { id: 1, name: '30-Yr Standard', term: 30, accelerated: false, targetYears: null, color: '#2563eb' },
  { id: 2, name: '20-Yr Standard', term: 20, accelerated: false, targetYears: null, color: '#0d7264' },
  { id: 3, name: '50-Yr Standard', term: 50, accelerated: false, targetYears: null, color: '#dc2626' },
  { id: 4, name: '50-Yr (Paid in 30)', term: 50, accelerated: true, targetYears: 30, color: '#d97706' },
  { id: 5, name: '30-Yr (Paid in 20)', term: 30, accelerated: true, targetYears: 20, color: '#7c3aed' },
  { id: 6, name: '50-Yr Accelerated', term: 50, accelerated: true, targetYears: 36.46, color: '#db2777' },
  { id: 7, name: '50-Yr (3.5% Down)', term: 50, accelerated: false, targetYears: null, color: '#0891b2', specialDown: 3.5 },
];

const CUSTOM_PALETTE = ['#0f766e', '#b45309', '#4338ca', '#be123c', '#15803d', '#6d28d9'];

const CHART_GRID = { stroke: '#e5e1db' };
const TOOLTIP_STYLE = {
  backgroundColor: '#ffffff',
  border: '1px solid #d6d0c7',
  borderRadius: '8px',
  fontSize: '13px',
  boxShadow: '0 2px 8px rgba(28, 25, 23, 0.08)',
};

const formatYears = (y) => {
  const totalMonths = Math.round(y * 12);
  const years = Math.floor(totalMonths / 12);
  const months = totalMonths % 12;
  if (months === 0) return `${years} yrs`;
  if (years === 0) return `${months} mos`;
  return `${years} yrs ${months} mos`;
};

const fmt = (n) => Math.round(n).toLocaleString();

/**
 * Pure amortization calculator supporting:
 * - Standard fixed terms
 * - Target-year accelerated payoff
 * - Extra monthly principal payments
 * - Zero-interest rate edge cases
 */
function calculateMortgage(
  principal,
  annualRate,
  years,
  acceleratedTargetYears = null,
  extraMonthlyPayment = 0
) {
  const basePayments = Math.max(1, Math.round(years * 12));
  const targetPayments = acceleratedTargetYears
    ? Math.max(1, Math.round(acceleratedTargetYears * 12))
    : basePayments;

  if (principal <= 0) {
    return {
      monthlyPayment: 0,
      baseMonthlyPayment: 0,
      totalPaid: 0,
      totalInterest: 0,
      numPayments: 0,
      actualTerm: 0,
    };
  }

  const calcScheduledPayment = (p, rate, months) => {
    if (rate <= 0) return p / months;
    const r = rate / 100 / 12;
    const factor = Math.pow(1 + r, months);
    return (p * (r * factor)) / (factor - 1);
  };

  const baseMonthlyPayment = calcScheduledPayment(principal, annualRate, basePayments);
  const scheduledPayment = acceleratedTargetYears
    ? calcScheduledPayment(principal, annualRate, targetPayments)
    : baseMonthlyPayment;
  const intendedMonthlyPayment = scheduledPayment + Math.max(0, extraMonthlyPayment);

  // Fast closed-form path when neither target-year acceleration nor extra principal applies
  if (!acceleratedTargetYears && extraMonthlyPayment <= 0) {
    const totalPaid = baseMonthlyPayment * basePayments;
    return {
      monthlyPayment: baseMonthlyPayment,
      baseMonthlyPayment,
      totalPaid,
      totalInterest: Math.max(0, totalPaid - principal),
      numPayments: basePayments,
      actualTerm: basePayments / 12,
    };
  }

  const monthlyRate = annualRate > 0 ? annualRate / 100 / 12 : 0;
  let balance = principal;
  let totalPaid = 0;
  let totalInterest = 0;
  let monthsElapsed = 0;

  while (balance > 0.005 && monthsElapsed < basePayments) {
    monthsElapsed++;
    const interestPayment = balance * monthlyRate;
    const principalPayment = Math.min(intendedMonthlyPayment - interestPayment, balance);
    const actualPayment = interestPayment + principalPayment;
    balance -= principalPayment;
    totalPaid += actualPayment;
    totalInterest += interestPayment;
  }

  return {
    monthlyPayment: intendedMonthlyPayment,
    baseMonthlyPayment,
    totalPaid,
    totalInterest,
    numPayments: monthsElapsed,
    actualTerm: monthsElapsed / 12,
  };
}

/**
 * Generates an annual amortization schedule including optional PITI + PMI drop-off at 78% LTV.
 */
function generateAmortizationSchedule(result, housePrice, escrowConfig) {
  const schedule = [];
  const monthlyRate = result.rate > 0 ? result.rate / 100 / 12 : 0;
  const totalMonths = result.numPayments;
  const totalYears = Math.max(1, Math.ceil(totalMonths / 12));
  const pmiDropThreshold = housePrice * 0.78;
  const monthlyTax = escrowConfig.enabled ? (housePrice * (escrowConfig.taxRate / 100)) / 12 : 0;
  const monthlyInsurance = escrowConfig.enabled ? escrowConfig.annualInsurance / 12 : 0;
  const monthlyPmiRate =
    escrowConfig.enabled && result.effectiveDownPct < 20
      ? (result.principal * (escrowConfig.pmiRate / 100)) / 12
      : 0;

  let balance = result.principal;

  for (let year = 1; year <= totalYears; year++) {
    const startMonth = (year - 1) * 12;
    const monthsInYear = Math.min(12, Math.max(0, totalMonths - startMonth));
    let yearPrincipal = 0;
    let yearInterest = 0;
    let yearEscrowAndPmi = 0;

    for (let m = 0; m < monthsInYear && balance > 0.005; m++) {
      const hasPmi = monthlyPmiRate > 0 && balance > pmiDropThreshold;
      const interestPayment = balance * monthlyRate;
      const principalPayment = Math.min(result.monthlyPayment - interestPayment, balance);
      yearPrincipal += principalPayment;
      yearInterest += interestPayment;
      yearEscrowAndPmi += monthlyTax + monthlyInsurance + (hasPmi ? monthlyPmiRate : 0);
      balance -= principalPayment;
    }

    schedule.push({
      year,
      balance: Math.max(0, balance),
      principalPaid: yearPrincipal,
      interestPaid: yearInterest,
      escrowPaid: yearEscrowAndPmi,
      totalPaid: yearPrincipal + yearInterest + yearEscrowAndPmi,
    });

    if (balance <= 0.005) break;
  }

  return schedule;
}

/**
 * Standalone synced numeric + range control.
 * Supports free typing (including intermediate states) and commits clamped values on blur or Enter.
 */
function LoanInputField({
  label,
  value,
  onChange,
  sliderMin,
  sliderMax,
  sliderStep,
  inputMin,
  inputMax,
  inputStep,
  prefix,
  suffix,
  secondaryNote,
  hint,
}) {
  const inputId = useId();
  const sliderId = useId();
  const [draft, setDraft] = useState(String(value));
  const [isEditing, setIsEditing] = useState(false);

  useEffect(() => {
    if (!isEditing) {
      setDraft(String(value));
    }
  }, [value, isEditing]);

  const commitValue = (raw) => {
    const parsed = parseFloat(raw);
    if (Number.isNaN(parsed)) {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(inputMax, Math.max(inputMin, parsed));
    onChange(clamped);
    setDraft(String(clamped));
  };

  const handleInputChange = (e) => {
    const raw = e.target.value;
    setDraft(raw);
    const parsed = parseFloat(raw);
    if (!Number.isNaN(parsed) && parsed >= inputMin && parsed <= inputMax) {
      onChange(parsed);
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={inputId} className="text-sm font-medium text-stone-700">
          {label}
        </label>
        <div className="flex items-center gap-1.5">
          {prefix && <span className="font-mono text-sm text-stone-500">{prefix}</span>}
          <input
            id={inputId}
            type="number"
            inputMode="decimal"
            min={inputMin}
            max={inputMax}
            step={inputStep}
            value={draft}
            onFocus={() => setIsEditing(true)}
            onBlur={() => {
              setIsEditing(false);
              commitValue(draft);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            onChange={handleInputChange}
            className="numeric-input font-mono text-sm font-semibold text-right px-2.5 py-1 w-28"
          />
          {suffix && <span className="font-mono text-sm text-stone-500">{suffix}</span>}
        </div>
      </div>

      <input
        id={sliderId}
        type="range"
        aria-label={`${label} slider`}
        min={sliderMin}
        max={sliderMax}
        step={sliderStep}
        value={Math.min(sliderMax, Math.max(sliderMin, value))}
        onChange={(e) => {
          const next = parseFloat(e.target.value);
          setIsEditing(false);
          onChange(next);
        }}
      />

      <div className="flex justify-between items-center text-xs text-stone-500">
        <span>{hint}</span>
        {secondaryNote && <span className="font-mono text-stone-600">{secondaryNote}</span>}
      </div>
    </div>
  );
}

export default function MortgageAnalyzer() {
  const [housePrice, setHousePrice] = useState(200000);
  const [mortgageRate, setMortgageRate] = useState(6.5);
  const [downPaymentPercent, setDownPaymentPercent] = useState(5);
  const [selectedView, setSelectedView] = useState('overview');
  const [highlightedScenario, setHighlightedScenario] = useState(null);
  const [activeScenarios, setActiveScenarios] = useState([1, 2, 3]);
  const tabRefs = useRef([]);

  // Phase 2: Custom Scenario Builder state
  const [customScenarios, setCustomScenarios] = useState([]);
  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customTerm, setCustomTerm] = useState(25);
  const [customExtraMonthly, setCustomExtraMonthly] = useState(250);

  // Phase 2: Optional PITI + PMI Estimator state
  const [includeEscrow, setIncludeEscrow] = useState(false);
  const [propertyTaxRate, setPropertyTaxRate] = useState(1.2);
  const [annualInsurance, setAnnualInsurance] = useState(1500);
  const [pmiRate, setPmiRate] = useState(0.5);

  // Phase 2: Expanded schedules per scenario ID
  const [expandedSchedules, setExpandedSchedules] = useState({});

  const scenarios = useMemo(() => {
    const builtIn = BASE_SCENARIOS.map((s) => ({ ...s, rate: mortgageRate, extraMonthly: 0, isCustom: false }));
    const custom = customScenarios.map((s) => ({ ...s, rate: mortgageRate, isCustom: true }));
    return [...builtIn, ...custom];
  }, [mortgageRate, customScenarios]);

  const results = useMemo(() => {
    const monthlyTax = includeEscrow ? (housePrice * (propertyTaxRate / 100)) / 12 : 0;
    const monthlyInsurance = includeEscrow ? annualInsurance / 12 : 0;
    const pmiDropThreshold = housePrice * 0.78;

    return scenarios
      .filter((s) => activeScenarios.includes(s.id))
      .map((scenario) => {
        const effectiveDownPct = scenario.specialDown ?? downPaymentPercent;
        const principal = Math.max(0, housePrice - (effectiveDownPct / 100) * housePrice);
        const calc = calculateMortgage(
          principal,
          scenario.rate,
          scenario.term,
          scenario.targetYears,
          scenario.extraMonthly || 0
        );

        const initialMonthlyPmi =
          includeEscrow && effectiveDownPct < 20 && principal > pmiDropThreshold
            ? (principal * (pmiRate / 100)) / 12
            : 0;

        let totalPmiPaid = 0;
        let pmiMonths = 0;
        if (includeEscrow && initialMonthlyPmi > 0 && calc.numPayments > 0) {
          const monthlyRate = scenario.rate > 0 ? scenario.rate / 100 / 12 : 0;
          let bal = principal;
          for (let m = 1; m <= calc.numPayments && bal > 0.005; m++) {
            if (bal > pmiDropThreshold) {
              totalPmiPaid += initialMonthlyPmi;
              pmiMonths++;
            }
            const interestPmt = bal * monthlyRate;
            const principalPmt = Math.min(calc.monthlyPayment - interestPmt, bal);
            bal -= principalPmt;
          }
        }

        const totalTaxAndIns = (monthlyTax + monthlyInsurance) * calc.numPayments;
        const totalEscrowAndPmi = totalTaxAndIns + totalPmiPaid;
        const initialMonthlyTotal = calc.monthlyPayment + monthlyTax + monthlyInsurance + initialMonthlyPmi;

        return {
          ...scenario,
          ...calc,
          principal,
          effectiveDownPct,
          monthlyTax,
          monthlyInsurance,
          initialMonthlyPmi,
          initialMonthlyTotal,
          totalPmiPaid,
          pmiMonths,
          totalEscrowAndPmi,
          grandTotalPaid: calc.totalPaid + totalPmiPaid + totalTaxAndIns,
        };
      });
  }, [
    scenarios,
    activeScenarios,
    housePrice,
    downPaymentPercent,
    includeEscrow,
    propertyTaxRate,
    annualInsurance,
    pmiRate,
  ]);

  const toggleScenario = useCallback((id) => {
    setActiveScenarios((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((item) => item !== id) : prev;
      }
      return [...prev, id];
    });
  }, []);

  const handleAddCustomScenario = (e) => {
    e.preventDefault();
    const cleanTerm = Math.min(50, Math.max(1, Math.round(Number(customTerm) || 30)));
    const cleanExtra = Math.min(50000, Math.max(0, Number(customExtraMonthly) || 0));
    const trimmedName = customName.trim();
    const label =
      trimmedName ||
      (cleanExtra > 0 ? `${cleanTerm}-Yr +$${fmt(cleanExtra)}/mo` : `${cleanTerm}-Yr Custom`);

    const nextId = `custom-${Date.now()}`;
    const color = CUSTOM_PALETTE[customScenarios.length % CUSTOM_PALETTE.length];

    const newScenario = {
      id: nextId,
      name: label,
      term: cleanTerm,
      accelerated: cleanExtra > 0,
      targetYears: null,
      extraMonthly: cleanExtra,
      color,
    };

    setCustomScenarios((prev) => [...prev, newScenario]);
    setActiveScenarios((prev) => [...prev, nextId]);
    setCustomName('');
    setCustomFormOpen(false);
  };

  const handleDeleteCustomScenario = useCallback((e, id) => {
    e.stopPropagation();
    setCustomScenarios((prev) => prev.filter((s) => s.id !== id));
    setActiveScenarios((prev) => {
      const next = prev.filter((item) => item !== id);
      return next.length > 0 ? next : [1];
    });
  }, []);

  const scheduleCache = useMemo(() => {
    const escrowConfig = {
      enabled: includeEscrow,
      taxRate: propertyTaxRate,
      annualInsurance,
      pmiRate,
    };
    const cache = {};
    results.forEach((r) => {
      cache[r.id] = generateAmortizationSchedule(r, housePrice, escrowConfig);
    });
    return cache;
  }, [results, housePrice, includeEscrow, propertyTaxRate, annualInsurance, pmiRate]);

  const comparisonData = useMemo(
    () =>
      results.map((r) => ({
        name: r.name,
        'Monthly Payment': Math.round(includeEscrow ? r.initialMonthlyTotal : r.monthlyPayment),
        'Monthly P&I': Math.round(r.monthlyPayment),
        'Monthly Tax/Ins/PMI': Math.round(r.monthlyTax + r.monthlyInsurance + r.initialMonthlyPmi),
        'Interest Cost': Math.round(r.totalInterest),
        'Taxes, Ins. & PMI': Math.round(r.totalEscrowAndPmi),
        'Total Cost': Math.round(includeEscrow ? r.grandTotalPaid : r.totalPaid),
        'Loan Amount': Math.round(r.principal),
        color: r.color,
      })),
    [results, includeEscrow]
  );

  const balanceOverTimeData = useMemo(() => {
    if (!results.length) return [];
    const maxTerm = Math.ceil(Math.max(...results.map((r) => r.actualTerm)));
    const step = maxTerm > 30 ? 2 : 1;
    const data = [];

    for (let year = 0; year <= maxTerm; year += step) {
      const point = { year };
      results.forEach((result) => {
        if (year === 0) {
          point[result.name] = Math.round(result.principal);
        } else if (year <= Math.ceil(result.actualTerm)) {
          const yearData = scheduleCache[result.id]?.[year - 1];
          if (yearData) point[result.name] = Math.round(yearData.balance);
        } else {
          point[result.name] = 0;
        }
      });
      data.push(point);
    }
    return data;
  }, [scheduleCache, results]);

  const equityBuildupData = useMemo(() => {
    if (!results.length) return [];
    const maxTerm = Math.ceil(Math.max(...results.map((r) => r.actualTerm)));
    const step = maxTerm > 30 ? 2 : 1;
    const data = [];

    for (let year = 0; year <= maxTerm; year += step) {
      const point = { year };
      results.forEach((result) => {
        const down = housePrice - result.principal;
        if (year === 0) {
          point[result.name] = Math.round(down);
        } else if (year <= Math.ceil(result.actualTerm)) {
          const yearData = scheduleCache[result.id]?.[year - 1];
          if (yearData) {
            point[result.name] = Math.round(down + (result.principal - yearData.balance));
          }
        } else {
          point[result.name] = Math.round(housePrice);
        }
      });
      data.push(point);
    }
    return data;
  }, [scheduleCache, results, housePrice]);

  const bestWorstAnalysis = useMemo(() => {
    if (results.length < 2) return null;
    const getMonthly = (r) => (includeEscrow ? r.initialMonthlyTotal : r.monthlyPayment);
    const lowestPayment = results.reduce((a, b) => (getMonthly(a) < getMonthly(b) ? a : b));
    const highestPayment = results.reduce((a, b) => (getMonthly(a) > getMonthly(b) ? a : b));
    const lowestCost = results.reduce((a, b) => (a.totalInterest < b.totalInterest ? a : b));
    const highestCost = results.reduce((a, b) => (a.totalInterest > b.totalInterest ? a : b));
    return {
      lowestPayment,
      highestPayment,
      lowestCost,
      highestCost,
      lowestMonthlyVal: getMonthly(lowestPayment),
      highestMonthlyVal: getMonthly(highestPayment),
      costDifference: highestCost.totalInterest - lowestCost.totalInterest,
    };
  }, [results, includeEscrow]);

  const handleTabKeyDown = useCallback((e, idx) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    const nextIdx = (idx + dir + VIEW_KEYS.length) % VIEW_KEYS.length;
    setSelectedView(VIEW_KEYS[nextIdx]);
    tabRefs.current[nextIdx]?.focus();
  }, []);

  const toggleScheduleExpand = useCallback((id) => {
    setExpandedSchedules((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const downloadScheduleCsv = useCallback(
    (result, schedule) => {
      const headers = includeEscrow
        ? ['Year', 'Principal Paid ($)', 'Interest Paid ($)', 'Taxes/Ins/PMI ($)', 'Total Paid ($)', 'Ending Balance ($)']
        : ['Year', 'Principal Paid ($)', 'Interest Paid ($)', 'Total Paid ($)', 'Ending Balance ($)'];

      const rows = schedule.map((row) =>
        includeEscrow
          ? [
              row.year,
              row.principalPaid.toFixed(2),
              row.interestPaid.toFixed(2),
              row.escrowPaid.toFixed(2),
              row.totalPaid.toFixed(2),
              row.balance.toFixed(2),
            ]
          : [
              row.year,
              row.principalPaid.toFixed(2),
              row.interestPaid.toFixed(2),
              row.totalPaid.toFixed(2),
              row.balance.toFixed(2),
            ]
      );

      const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const safeName = result.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      link.href = url;
      link.download = `wildman-amortization-${safeName}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    },
    [includeEscrow]
  );

  return (
    <div className="w-full min-h-screen px-4 py-8 md:px-8 md:py-12">
      <div className="max-w-7xl mx-auto space-y-5">
        {/* ── Header ─────────────────────────────────────────────────────────── */}
        <header className="animate-in card p-6 md:p-8">
          <div className="flex items-center gap-5">
            <img
              src="/wildmanlogo.png"
              alt="Wildman Mortgage Visualizer"
              className="h-14 md:h-16 w-auto flex-shrink-0"
            />
            <div>
              <h1 className="text-2xl md:text-4xl font-bold text-stone-900 leading-tight">
                Wildman Mortgage Visualizer
              </h1>
              <p className="mt-1 text-stone-600 text-sm md:text-base max-w-2xl">
                Model your exact home price, interest rate, and down payment across standard, accelerated, and custom loan structures.
              </p>
            </div>
          </div>
        </header>

        <main className="space-y-5">
          {/* ── Your Loan ──────────────────────────────────────────────────────── */}
          <section aria-labelledby="loan-inputs-heading" className="animate-in delay-100 card p-6 md:p-8">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-6">
              <h2 id="loan-inputs-heading" className="text-lg font-semibold text-stone-900">
                Your Loan Parameters
              </h2>
              <p className="text-xs text-stone-500">Type any exact figure or drag the sliders</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              <LoanInputField
                label="Home Price"
                value={housePrice}
                onChange={setHousePrice}
                sliderMin={50000}
                sliderMax={1000000}
                sliderStep={5000}
                inputMin={10000}
                inputMax={10000000}
                inputStep={1000}
                prefix="$"
                hint="Slider: $50K — $1M"
                secondaryNote={`Loan: $${fmt(housePrice - (downPaymentPercent / 100) * housePrice)}`}
              />

              <LoanInputField
                label="Interest Rate"
                value={mortgageRate}
                onChange={setMortgageRate}
                sliderMin={2}
                sliderMax={12}
                sliderStep={0.125}
                inputMin={0}
                inputMax={25}
                inputStep={0.05}
                suffix="%"
                hint="Slider: 2% — 12%"
              />

              <LoanInputField
                label="Down Payment"
                value={downPaymentPercent}
                onChange={setDownPaymentPercent}
                sliderMin={0}
                sliderMax={25}
                sliderStep={0.5}
                inputMin={0}
                inputMax={95}
                inputStep={0.5}
                suffix="%"
                hint="Slider: 0% — 25%"
                secondaryNote={`$${fmt((downPaymentPercent / 100) * housePrice)} down`}
              />
            </div>

            {/* ── Optional PITI + PMI Estimator ──────────────────────────────── */}
            <div className="mt-7 pt-6 border-t border-stone-200">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <label
                    htmlFor="toggle-escrow"
                    className="inline-flex items-center gap-3 cursor-pointer select-none"
                  >
                    <input
                      id="toggle-escrow"
                      type="checkbox"
                      checked={includeEscrow}
                      onChange={(e) => setIncludeEscrow(e.target.checked)}
                      className="w-4 h-4 rounded border-stone-300 accent-teal-700 cursor-pointer"
                    />
                    <span className="text-sm font-medium text-stone-800">
                      Include Property Taxes, Homeowner's Insurance & PMI
                    </span>
                  </label>
                  <p className="text-xs text-stone-500 mt-1 pl-7">
                    Automatically drops PMI once remaining loan balance reaches 78% of home price.
                  </p>
                </div>

                {includeEscrow && (
                  <span className="font-mono text-xs px-2.5 py-1 rounded bg-teal-50 text-teal-800 border border-teal-200">
                    Est. Tax & Ins: ${fmt((housePrice * (propertyTaxRate / 100) + annualInsurance) / 12)}/mo
                  </span>
                )}
              </div>

              {includeEscrow && (
                <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-6 p-4 rounded-lg bg-stone-50 border border-stone-200">
                  <div className="space-y-1.5">
                    <label htmlFor="prop-tax-input" className="block text-xs font-medium text-stone-600">
                      Annual Property Tax Rate (%)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="prop-tax-input"
                        type="number"
                        inputMode="decimal"
                        min={0}
                        max={10}
                        step={0.05}
                        value={propertyTaxRate}
                        onChange={(e) =>
                          setPropertyTaxRate(Math.min(10, Math.max(0, parseFloat(e.target.value) || 0)))
                        }
                        className="numeric-input font-mono text-sm font-semibold text-right px-2.5 py-1 w-24"
                      />
                      <span className="font-mono text-xs text-stone-500">
                        % (${fmt((housePrice * (propertyTaxRate / 100)) / 12)}/mo)
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="insurance-input" className="block text-xs font-medium text-stone-600">
                      Annual Homeowner's Insurance ($)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-xs text-stone-500">$</span>
                      <input
                        id="insurance-input"
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={50000}
                        step={100}
                        value={annualInsurance}
                        onChange={(e) =>
                          setAnnualInsurance(Math.min(50000, Math.max(0, parseFloat(e.target.value) || 0)))
                        }
                        className="numeric-input font-mono text-sm font-semibold text-right px-2.5 py-1 w-28"
                      />
                      <span className="font-mono text-xs text-stone-500">
                        /yr (${fmt(annualInsurance / 12)}/mo)
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="pmi-input" className="block text-xs font-medium text-stone-600">
                      Annual PMI Rate (if &lt; 20% down)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="pmi-input"
                        type="number"
                        inputMode="decimal"
                        min={0}
                        max={5}
                        step={0.05}
                        value={pmiRate}
                        onChange={(e) =>
                          setPmiRate(Math.min(5, Math.max(0, parseFloat(e.target.value) || 0)))
                        }
                        className="numeric-input font-mono text-sm font-semibold text-right px-2.5 py-1 w-24"
                      />
                      <span className="font-mono text-xs text-stone-500">
                        % {downPaymentPercent >= 20 ? '(Waived ≥20%)' : ''}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* ── Compare These Options ──────────────────────────────────────────── */}
          <section aria-labelledby="scenario-select-heading" className="animate-in delay-200 card p-6 md:p-8">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
              <div>
                <h2 id="scenario-select-heading" className="text-lg font-semibold text-stone-900">
                  Compare Loan Scenarios
                </h2>
                <p className="text-xs text-stone-500 mt-0.5">
                  {activeScenarios.length} selected (minimum 1)
                </p>
              </div>

              <button
                type="button"
                aria-expanded={customFormOpen}
                onClick={() => setCustomFormOpen((prev) => !prev)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-teal-700 text-teal-800 bg-teal-50/70 hover:bg-teal-100/70 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
              >
                {customFormOpen ? 'Close Custom Builder' : '+ Add Custom Scenario'}
              </button>
            </div>

            {customFormOpen && (
              <form
                onSubmit={handleAddCustomScenario}
                className="mb-6 p-4 md:p-5 rounded-lg bg-stone-50 border border-stone-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end"
              >
                <div>
                  <label htmlFor="custom-scenario-name" className="block text-xs font-medium text-stone-700 mb-1">
                    Scenario Label (optional)
                  </label>
                  <input
                    id="custom-scenario-name"
                    type="text"
                    maxLength={32}
                    placeholder="e.g., 15-Yr + $300 Extra"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    className="numeric-input text-sm px-3 py-1.5 w-full"
                  />
                </div>

                <div>
                  <label htmlFor="custom-scenario-term" className="block text-xs font-medium text-stone-700 mb-1">
                    Loan Term (Years)
                  </label>
                  <input
                    id="custom-scenario-term"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={50}
                    step={1}
                    value={customTerm}
                    onChange={(e) => setCustomTerm(e.target.value)}
                    className="numeric-input font-mono text-sm font-semibold px-3 py-1.5 w-full"
                  />
                </div>

                <div>
                  <label htmlFor="custom-scenario-extra" className="block text-xs font-medium text-stone-700 mb-1">
                    Extra Monthly Principal ($)
                  </label>
                  <input
                    id="custom-scenario-extra"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={50000}
                    step={25}
                    value={customExtraMonthly}
                    onChange={(e) => setCustomExtraMonthly(e.target.value)}
                    className="numeric-input font-mono text-sm font-semibold px-3 py-1.5 w-full"
                  />
                </div>

                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="flex-1 px-4 py-2 rounded-lg text-xs font-semibold bg-teal-700 text-white hover:bg-teal-800 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
                  >
                    Add Scenario
                  </button>
                </div>
              </form>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
              {scenarios.map((scenario) => {
                const active = activeScenarios.includes(scenario.id);
                return (
                  <div
                    key={scenario.id}
                    className="relative group"
                    onMouseEnter={() => setHighlightedScenario(scenario.id)}
                    onMouseLeave={() => setHighlightedScenario(null)}
                  >
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleScenario(scenario.id)}
                      className="w-full h-full text-left p-4 rounded-lg border transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
                      style={{
                        borderColor: active ? scenario.color : '#e5e1db',
                        borderWidth: active ? '2px' : '1px',
                        backgroundColor: active ? `${scenario.color}0d` : '#faf9f7',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            aria-hidden="true"
                            className="w-2.5 h-2.5 rounded-sm flex-shrink-0"
                            style={{ backgroundColor: scenario.color, opacity: active ? 1 : 0.45 }}
                          />
                          <span className="text-sm font-medium text-stone-900 truncate">
                            {scenario.name}
                          </span>
                        </div>
                        <span
                          className={`text-[11px] font-mono px-1.5 py-0.5 rounded flex-shrink-0 ${
                            active ? 'bg-stone-900 text-white' : 'bg-stone-200/70 text-stone-500'
                          }`}
                        >
                          {active ? 'ON' : 'OFF'}
                        </span>
                      </div>

                      <div className="text-xs text-stone-500 font-mono pl-[18px]">
                        {scenario.term}yr @ {scenario.rate}%
                        {scenario.targetYears && ` → ${formatYears(scenario.targetYears)}`}
                        {scenario.extraMonthly > 0 && ` + $${fmt(scenario.extraMonthly)}/mo`}
                      </div>

                      {scenario.specialDown !== undefined && (
                        <span className="mt-2 ml-[18px] inline-block px-2 py-0.5 rounded text-xs font-medium bg-amber-50 text-amber-800 border border-amber-200">
                          Fixed {scenario.specialDown}% down
                        </span>
                      )}

                      {scenario.isCustom && (
                        <span className="mt-2 ml-[18px] inline-block px-2 py-0.5 rounded text-xs font-medium bg-teal-50 text-teal-800 border border-teal-200">
                          Custom
                        </span>
                      )}
                    </button>

                    {scenario.isCustom && (
                      <button
                        type="button"
                        aria-label={`Remove ${scenario.name}`}
                        onClick={(e) => handleDeleteCustomScenario(e, scenario.id)}
                        className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-stone-800 text-white text-xs font-bold flex items-center justify-center shadow hover:bg-red-700 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-red-700"
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* ── Tab + Content ──────────────────────────────────────────────────── */}
          <section aria-label="Mortgage visualizations and tables" className="animate-in delay-300 card overflow-hidden">
            <div
              role="tablist"
              aria-label="Analysis views"
              className="flex border-b border-stone-200 px-6 pt-1 gap-1 overflow-x-auto"
            >
              {VIEW_KEYS.map((view, idx) => {
                const isSelected = selectedView === view;
                return (
                  <button
                    key={view}
                    ref={(el) => {
                      tabRefs.current[idx] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`tab-${view}`}
                    aria-selected={isSelected}
                    aria-controls={`panel-${view}`}
                    tabIndex={isSelected ? 0 : -1}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    onClick={() => setSelectedView(view)}
                    className={`px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 ${
                      isSelected
                        ? 'border-teal-700 text-teal-800'
                        : 'border-transparent text-stone-500 hover:text-stone-800 hover:border-stone-300'
                    }`}
                  >
                    {VIEW_LABELS[view]}
                  </button>
                );
              })}
            </div>

            <div
              role="tabpanel"
              id={`panel-${selectedView}`}
              aria-labelledby={`tab-${selectedView}`}
              className="p-6 md:p-8"
            >
              {/* Summary */}
              {selectedView === 'overview' && (
                <div className="animate-in overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b-2 border-stone-200">
                        {(includeEscrow
                          ? [
                              'Scenario',
                              'Payoff',
                              'Loan Amount',
                              'P&I / mo',
                              'Tax/Ins/PMI',
                              'Total / mo',
                              'Interest Cost',
                              'Total Paid',
                            ]
                          : ['Scenario', 'Payoff', 'Rate', 'Loan Amount', 'Monthly P&I', 'Total Paid', 'Interest Cost']
                        ).map((h, i) => (
                          <th
                            key={h}
                            scope="col"
                            className={`py-3 px-4 text-xs font-semibold text-stone-500 uppercase tracking-wider ${
                              i === 0 ? 'text-left' : 'text-right'
                            }`}
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {results.map((result) => (
                        <tr
                          key={result.id}
                          className={`border-b border-stone-100 transition-colors ${
                            highlightedScenario === result.id ? 'bg-stone-50' : 'hover:bg-stone-50'
                          }`}
                        >
                          <td className="py-3.5 px-4 font-medium text-sm" style={{ color: result.color }}>
                            <span className="inline-flex items-center gap-2">
                              <span
                                aria-hidden="true"
                                className="w-2 h-2 rounded-sm flex-shrink-0"
                                style={{ backgroundColor: result.color }}
                              />
                              {result.name}
                            </span>
                          </td>
                          <td className="text-right py-3.5 px-4 font-mono text-xs text-stone-600">
                            {result.term}yr
                            {result.accelerated && (
                              <span className="text-stone-500 ml-1">→ {formatYears(result.actualTerm)}</span>
                            )}
                          </td>
                          {!includeEscrow && (
                            <td className="text-right py-3.5 px-4 font-mono text-xs text-stone-600">
                              {result.rate}%
                            </td>
                          )}
                          <td className="text-right py-3.5 px-4 font-mono text-xs text-stone-600">
                            ${fmt(result.principal)}
                          </td>
                          <td
                            className="text-right py-3.5 px-4 font-mono text-sm font-semibold"
                            style={{ color: includeEscrow ? '#44403c' : result.color }}
                          >
                            ${fmt(result.monthlyPayment)}
                          </td>
                          {includeEscrow && (
                            <>
                              <td className="text-right py-3.5 px-4 font-mono text-xs text-stone-600">
                                +${fmt(result.monthlyTax + result.monthlyInsurance + result.initialMonthlyPmi)}
                                {result.pmiMonths > 0 && (
                                  <span className="block text-[11px] text-stone-400">
                                    PMI {formatYears(result.pmiMonths / 12)}
                                  </span>
                                )}
                              </td>
                              <td
                                className="text-right py-3.5 px-4 font-mono text-sm font-semibold"
                                style={{ color: result.color }}
                              >
                                ${fmt(result.initialMonthlyTotal)}
                              </td>
                            </>
                          )}
                          {!includeEscrow && (
                            <td className="text-right py-3.5 px-4 font-mono text-xs text-stone-700">
                              ${fmt(result.totalPaid)}
                            </td>
                          )}
                          <td
                            className="text-right py-3.5 px-4 font-mono text-sm font-semibold"
                            style={{ color: result.color }}
                          >
                            ${fmt(result.totalInterest)}
                          </td>
                          {includeEscrow && (
                            <td className="text-right py-3.5 px-4 font-mono text-xs text-stone-700">
                              ${fmt(result.grandTotalPaid)}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Monthly Payments */}
              {selectedView === 'payments' && (
                <div className="animate-in">
                  <h2 className="text-base font-semibold text-stone-800 mb-6">
                    {includeEscrow
                      ? 'Initial Monthly Payment Breakdown (P&I + Tax, Insurance & PMI)'
                      : 'Monthly Payment Comparison (Principal & Interest)'}
                  </h2>
                  <ResponsiveContainer width="100%" height={380}>
                    <BarChart data={comparisonData} barSize={40}>
                      <CartesianGrid strokeDasharray="4 4" vertical={false} {...CHART_GRID} />
                      <XAxis
                        dataKey="name"
                        tick={{ fill: '#57534e', fontSize: 11 }}
                        angle={-12}
                        textAnchor="end"
                        height={72}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        tick={{ fill: '#78716c', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={(v) => `$${(v / 1000).toFixed(1)}k`}
                      />
                      <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => `$${fmt(v)}`} />
                      {includeEscrow ? (
                        <>
                          <Legend wrapperStyle={{ fontSize: '12px', color: '#57534e' }} />
                          <Bar dataKey="Monthly P&I" stackId="m" fill="#0d7264" radius={[0, 0, 0, 0]} />
                          <Bar dataKey="Monthly Tax/Ins/PMI" stackId="m" fill="#d97706" radius={[4, 4, 0, 0]} />
                        </>
                      ) : (
                        <Bar dataKey="Monthly Payment" radius={[4, 4, 0, 0]}>
                          {comparisonData.map((entry, i) => (
                            <Cell key={i} fill={entry.color} />
                          ))}
                        </Bar>
                      )}
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}

              {/* Total Costs */}
              {selectedView === 'costs' && (
                <div className="animate-in space-y-10">
                  <div>
                    <h2 className="text-base font-semibold text-stone-800 mb-6">
                      {includeEscrow
                        ? 'Lifetime Cost Breakdown (Principal, Interest & Taxes/Ins/PMI)'
                        : 'Principal vs. Total Interest Paid'}
                    </h2>
                    <ResponsiveContainer width="100%" height={380}>
                      <BarChart data={comparisonData} layout="vertical" barSize={22}>
                        <CartesianGrid strokeDasharray="4 4" horizontal={false} {...CHART_GRID} />
                        <XAxis
                          type="number"
                          tick={{ fill: '#78716c', fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`}
                        />
                        <YAxis
                          dataKey="name"
                          type="category"
                          width={155}
                          tick={{ fill: '#57534e', fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => `$${fmt(v)}`} />
                        <Legend wrapperStyle={{ fontSize: '12px', color: '#57534e' }} />
                        <Bar dataKey="Loan Amount" stackId="a" fill="#0d7264" radius={[0, 0, 0, 0]} />
                        <Bar
                          dataKey="Interest Cost"
                          stackId="a"
                          fill="#b91c1c"
                          radius={includeEscrow ? [0, 0, 0, 0] : [0, 4, 4, 0]}
                        />
                        {includeEscrow && (
                          <Bar dataKey="Taxes, Ins. & PMI" stackId="a" fill="#d97706" radius={[0, 4, 4, 0]} />
                        )}
                      </BarChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="pt-8 border-t border-stone-200">
                    <h2 className="text-base font-semibold text-stone-800 mb-6">
                      Total Interest Cost by Scenario
                    </h2>
                    <ResponsiveContainer width="100%" height={340}>
                      <BarChart data={comparisonData} barSize={40}>
                        <CartesianGrid strokeDasharray="4 4" vertical={false} {...CHART_GRID} />
                        <XAxis
                          dataKey="name"
                          tick={{ fill: '#57534e', fontSize: 11 }}
                          angle={-12}
                          textAnchor="end"
                          height={72}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          tick={{ fill: '#78716c', fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`}
                        />
                        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => [`$${fmt(v)}`, 'Interest Cost']} />
                        <Bar dataKey="Interest Cost" radius={[4, 4, 0, 0]}>
                          {comparisonData.map((entry, i) => (
                            <Cell key={i} fill={entry.color} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Equity */}
              {selectedView === 'equity' && (
                <div className="animate-in space-y-10">
                  <div>
                    <h2 className="text-base font-semibold text-stone-800 mb-6">
                      Home Equity Built Over Time
                    </h2>
                    <ResponsiveContainer width="100%" height={420}>
                      <LineChart data={equityBuildupData}>
                        <CartesianGrid strokeDasharray="4 4" {...CHART_GRID} />
                        <XAxis
                          dataKey="year"
                          tick={{ fill: '#78716c', fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          label={{
                            value: 'Years',
                            position: 'insideBottom',
                            offset: -4,
                            fill: '#78716c',
                            fontSize: 11,
                          }}
                        />
                        <YAxis
                          tick={{ fill: '#78716c', fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`}
                          label={{
                            value: 'Total Equity ($)',
                            angle: -90,
                            position: 'insideLeft',
                            fill: '#78716c',
                            fontSize: 11,
                          }}
                        />
                        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => `$${fmt(v)}`} />
                        <Legend wrapperStyle={{ fontSize: '12px', color: '#57534e' }} />
                        {results.map((result) => (
                          <Line
                            key={result.id}
                            type="monotone"
                            dataKey={result.name}
                            stroke={result.color}
                            strokeWidth={highlightedScenario === result.id ? 3 : 2}
                            dot={false}
                            opacity={highlightedScenario && highlightedScenario !== result.id ? 0.25 : 1}
                          />
                        ))}
                      </LineChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="pt-8 border-t border-stone-200">
                    <h2 className="text-base font-semibold text-stone-800 mb-6">
                      Remaining Loan Balance Over Time
                    </h2>
                    <ResponsiveContainer width="100%" height={420}>
                      <LineChart data={balanceOverTimeData}>
                        <CartesianGrid strokeDasharray="4 4" {...CHART_GRID} />
                        <XAxis
                          dataKey="year"
                          tick={{ fill: '#78716c', fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          label={{
                            value: 'Years',
                            position: 'insideBottom',
                            offset: -4,
                            fill: '#78716c',
                            fontSize: 11,
                          }}
                        />
                        <YAxis
                          tick={{ fill: '#78716c', fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`}
                          label={{
                            value: 'Balance ($)',
                            angle: -90,
                            position: 'insideLeft',
                            fill: '#78716c',
                            fontSize: 11,
                          }}
                        />
                        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => `$${fmt(v)}`} />
                        <Legend wrapperStyle={{ fontSize: '12px', color: '#57534e' }} />
                        {results.map((result) => (
                          <Line
                            key={result.id}
                            type="monotone"
                            dataKey={result.name}
                            stroke={result.color}
                            strokeWidth={highlightedScenario === result.id ? 3 : 2}
                            dot={false}
                            opacity={highlightedScenario && highlightedScenario !== result.id ? 0.25 : 1}
                          />
                        ))}
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Year-by-Year */}
              {selectedView === 'amortization' && results.length > 0 && (
                <div className="animate-in space-y-10">
                  {results.map((result, idx) => {
                    const schedule = scheduleCache[result.id] || [];
                    const isExpanded = !!expandedSchedules[result.id];
                    const visibleRows = isExpanded ? schedule : schedule.slice(0, 10);
                    const chartData = visibleRows.map((s) => ({
                      year: s.year,
                      Principal: Math.round(s.principalPaid),
                      Interest: Math.round(s.interestPaid),
                    }));

                    return (
                      <article
                        key={result.id}
                        className={idx > 0 ? 'pt-8 border-t border-stone-200' : ''}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                          <div>
                            <h2 className="text-base font-semibold" style={{ color: result.color }}>
                              {result.name}
                            </h2>
                            <p className="text-xs text-stone-500 font-mono mt-0.5">
                              Full payoff: {formatYears(result.actualTerm)} · ${fmt(result.monthlyPayment)}/mo P&I
                            </p>
                          </div>

                          <div className="flex items-center gap-2">
                            {schedule.length > 10 && (
                              <button
                                type="button"
                                aria-expanded={isExpanded}
                                onClick={() => toggleScheduleExpand(result.id)}
                                className="px-3 py-1.5 rounded-lg text-xs font-medium border border-stone-300 text-stone-700 hover:bg-stone-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
                              >
                                {isExpanded ? 'Show First 10 Years' : `Show All ${schedule.length} Years`}
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => downloadScheduleCsv(result, schedule)}
                              className="px-3 py-1.5 rounded-lg text-xs font-medium border border-stone-300 text-stone-700 hover:bg-stone-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
                            >
                              Download CSV
                            </button>
                          </div>
                        </div>

                        <div className="mb-6">
                          <ResponsiveContainer width="100%" height={260}>
                            <BarChart data={chartData} barSize={isExpanded && schedule.length > 25 ? 10 : 18}>
                              <CartesianGrid strokeDasharray="4 4" vertical={false} {...CHART_GRID} />
                              <XAxis
                                dataKey="year"
                                tick={{ fill: '#78716c', fontSize: 11 }}
                                axisLine={false}
                                tickLine={false}
                              />
                              <YAxis
                                tick={{ fill: '#78716c', fontSize: 11 }}
                                axisLine={false}
                                tickLine={false}
                                tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`}
                              />
                              <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => `$${fmt(v)}`} />
                              <Legend wrapperStyle={{ fontSize: '12px', color: '#57534e' }} />
                              <Bar dataKey="Principal" stackId="a" fill="#0d7264" radius={[0, 0, 0, 0]} />
                              <Bar dataKey="Interest" stackId="a" fill="#b91c1c" radius={[3, 3, 0, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full text-sm">
                            <thead>
                              <tr className="border-b-2 border-stone-200">
                                {(includeEscrow
                                  ? ['Year', 'Principal Paid', 'Interest Paid', 'Tax/Ins/PMI', 'Total Paid', 'Balance']
                                  : ['Year', 'Principal Paid', 'Interest Paid', 'Total Paid', 'Balance']
                                ).map((h, i) => (
                                  <th
                                    key={h}
                                    scope="col"
                                    className={`py-2.5 px-3 text-xs font-semibold text-stone-500 uppercase tracking-wider ${
                                      i === 0 ? 'text-left' : 'text-right'
                                    }`}
                                  >
                                    {h}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {visibleRows.map((s) => (
                                <tr
                                  key={s.year}
                                  className="border-b border-stone-100 hover:bg-stone-50 transition-colors"
                                >
                                  <td className="py-2.5 px-3 font-mono text-xs text-stone-600">{s.year}</td>
                                  <td className="text-right py-2.5 px-3 font-mono text-xs text-teal-800">
                                    ${fmt(s.principalPaid)}
                                  </td>
                                  <td className="text-right py-2.5 px-3 font-mono text-xs text-red-700">
                                    ${fmt(s.interestPaid)}
                                  </td>
                                  {includeEscrow && (
                                    <td className="text-right py-2.5 px-3 font-mono text-xs text-amber-800">
                                      ${fmt(s.escrowPaid)}
                                    </td>
                                  )}
                                  <td className="text-right py-2.5 px-3 font-mono text-xs text-stone-600">
                                    ${fmt(s.totalPaid)}
                                  </td>
                                  <td className="text-right py-2.5 px-3 font-mono text-xs font-semibold text-stone-800">
                                    ${fmt(s.balance)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* ── What the Numbers Show ──────────────────────────────────────────── */}
          {bestWorstAnalysis && (
            <section
              aria-labelledby="analysis-summary-heading"
              className="animate-in delay-500 card overflow-hidden"
            >
              <div className="flex">
                <div aria-hidden="true" className="w-1 bg-teal-700 flex-shrink-0" />
                <div className="flex-1 p-6 md:p-8">
                  <h3 id="analysis-summary-heading" className="text-lg font-semibold text-stone-900 mb-6">
                    What the Numbers Show
                  </h3>

                  <div className="grid grid-cols-2 md:grid-cols-4 gap-6 pb-6 border-b border-stone-200">
                    <div>
                      <p className="text-xs text-stone-500 mb-1">
                        {includeEscrow ? 'Lowest initial payment' : 'Lowest payment'}
                      </p>
                      <p className="text-xl font-bold font-mono text-stone-900">
                        ${fmt(bestWorstAnalysis.lowestMonthlyVal)}
                        <span className="text-sm font-normal text-stone-500">/mo</span>
                      </p>
                      <p
                        className="text-xs mt-0.5 font-medium"
                        style={{ color: bestWorstAnalysis.lowestPayment.color }}
                      >
                        {bestWorstAnalysis.lowestPayment.name}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-stone-500 mb-1">
                        {includeEscrow ? 'Highest initial payment' : 'Highest payment'}
                      </p>
                      <p className="text-xl font-bold font-mono text-stone-900">
                        ${fmt(bestWorstAnalysis.highestMonthlyVal)}
                        <span className="text-sm font-normal text-stone-500">/mo</span>
                      </p>
                      <p
                        className="text-xs mt-0.5 font-medium"
                        style={{ color: bestWorstAnalysis.highestPayment.color }}
                      >
                        {bestWorstAnalysis.highestPayment.name}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-stone-500 mb-1">Least interest</p>
                      <p className="text-xl font-bold font-mono text-teal-800">
                        ${fmt(bestWorstAnalysis.lowestCost.totalInterest)}
                      </p>
                      <p
                        className="text-xs mt-0.5 font-medium"
                        style={{ color: bestWorstAnalysis.lowestCost.color }}
                      >
                        {bestWorstAnalysis.lowestCost.name}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-stone-500 mb-1">Most interest</p>
                      <p className="text-xl font-bold font-mono text-red-700">
                        ${fmt(bestWorstAnalysis.highestCost.totalInterest)}
                      </p>
                      <p
                        className="text-xs mt-0.5 font-medium"
                        style={{ color: bestWorstAnalysis.highestCost.color }}
                      >
                        {bestWorstAnalysis.highestCost.name}
                      </p>
                    </div>
                  </div>

                  <p className="mt-6 text-sm text-stone-700 leading-relaxed">
                    Interest cost ranges from{' '}
                    <span className="font-semibold text-teal-800 font-mono">
                      ${fmt(bestWorstAnalysis.lowestCost.totalInterest)}
                    </span>{' '}
                    to{' '}
                    <span className="font-semibold text-red-700 font-mono">
                      ${fmt(bestWorstAnalysis.highestCost.totalInterest)}
                    </span>{' '}
                    across these scenarios — a{' '}
                    <span className="font-semibold text-stone-900 font-mono">
                      ${fmt(bestWorstAnalysis.costDifference)}
                    </span>{' '}
                    spread. Monthly payments range from{' '}
                    <span className="font-semibold text-stone-900 font-mono">
                      ${fmt(bestWorstAnalysis.lowestMonthlyVal)}
                    </span>{' '}
                    to{' '}
                    <span className="font-semibold text-stone-900 font-mono">
                      ${fmt(bestWorstAnalysis.highestMonthlyVal)}/mo
                    </span>
                    . Lower payment now means more paid over time. Higher payment builds equity faster and costs
                    less overall.
                  </p>
                </div>
              </div>
            </section>
          )}
        </main>

        {/* ── Notes ──────────────────────────────────────────────────────────── */}
        <footer className="animate-in delay-600 rounded-xl border border-stone-200 bg-stone-100 px-6 py-5 md:px-8 md:py-6 text-stone-600 text-sm">
          <p className="font-semibold text-stone-700 mb-2">Keep in mind</p>
          <ul className="space-y-1 list-disc list-inside">
            <li>
              {includeEscrow
                ? 'Escrow estimates include property tax, homeowner’s insurance, and PMI (automatically removed at 78% loan-to-value)'
                : 'Default figures show principal and interest only — toggle the tax, insurance & PMI estimator above for full monthly outlay'}
            </li>
            <li>Accelerated and extra-principal scenarios show the interest saved by paying above the scheduled minimum</li>
            <li>Actual lender quotes may vary based on credit score, HOA dues, and local tax assessments</li>
          </ul>
        </footer>
      </div>
    </div>
  );
}