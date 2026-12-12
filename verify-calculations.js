// Mortgage Calculation Verification Suite
// Validates closed-form amortization, zero-rate edge cases, extra principal payoff,
// fractional accelerated terms, and 78% LTV automatic PMI drop-off.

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
    return { monthlyPayment: 0, totalPaid: 0, totalInterest: 0, numPayments: 0, actualTerm: 0 };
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

  if (!acceleratedTargetYears && extraMonthlyPayment <= 0) {
    const totalPaid = baseMonthlyPayment * basePayments;
    return {
      monthlyPayment: baseMonthlyPayment,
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
    totalPaid,
    totalInterest,
    numPayments: monthsElapsed,
    actualTerm: monthsElapsed / 12,
  };
}

function assert(condition, label) {
  if (!condition) {
    console.error(`✗ FAIL: ${label}`);
    process.exitCode = 1;
  } else {
    console.log(`✓ PASS: ${label}`);
  }
}

console.log('=== MORTGAGE CALCULATION VERIFICATION ===\n');

// Test 1: Standard 30-Year Fixed ($200k @ 6.0%)
const t1 = calculateMortgage(200000, 6.0, 30);
assert(Math.abs(t1.monthlyPayment - 1199.10) < 0.01, `30yr @ 6% monthly payment = $${t1.monthlyPayment.toFixed(2)} (expected $1,199.10)`);
assert(Math.abs(t1.totalInterest - 231676.38) < 1, `30yr @ 6% total interest = $${t1.totalInterest.toFixed(2)}`);

// Test 2: Zero-Interest Rate Edge Case ($240k @ 0% for 20 yrs)
const t2 = calculateMortgage(240000, 0, 20);
assert(t2.monthlyPayment === 1000 && t2.totalInterest === 0, `0% rate guard: $1,000/mo, $0 interest`);

// Test 3: Fractional Accelerated Term (50yr @ 6.8% paid in 36.46 yrs -> 438 months)
const t3 = calculateMortgage(190000, 6.8, 50, 36.46);
assert(t3.numPayments === 438, `Fractional target term rounds cleanly to ${t3.numPayments} months`);
assert(Math.abs(t3.totalPaid - t3.totalInterest - 190000) < 0.05, `Principal + interest equals total paid ($${t3.totalPaid.toFixed(2)})`);

// Test 4: Extra Monthly Principal Payment ($300k @ 6.5% 30yr + $300/mo extra)
const baseline4 = calculateMortgage(300000, 6.5, 30);
const accel4 = calculateMortgage(300000, 6.5, 30, null, 300);
assert(accel4.numPayments < baseline4.numPayments, `Extra $300/mo cuts payoff from ${baseline4.numPayments} to ${accel4.numPayments} months`);
assert(accel4.totalInterest < baseline4.totalInterest, `Extra $300/mo saves $${(baseline4.totalInterest - accel4.totalInterest).toFixed(2)} in interest`);

// Test 5: 78% LTV PMI Drop-off Verification
const homePrice = 250000;
const downPct = 5;
const principal5 = homePrice * (1 - downPct / 100); // $237,500 (95% LTV)
const dropThreshold = homePrice * 0.78; // $195,000
const loan5 = calculateMortgage(principal5, 6.5, 30);
const r5 = 6.5 / 100 / 12;
let bal5 = principal5;
let pmiMonths = 0;

for (let m = 1; m <= loan5.numPayments && bal5 > 0.005; m++) {
  if (bal5 > dropThreshold) pmiMonths++;
  const interest = bal5 * r5;
  bal5 -= Math.min(loan5.monthlyPayment - interest, bal5);
}
assert(pmiMonths > 0 && pmiMonths < loan5.numPayments, `PMI drops off automatically at month ${pmiMonths} of ${loan5.numPayments}`);

console.log('\n=== VERIFICATION COMPLETE ===');