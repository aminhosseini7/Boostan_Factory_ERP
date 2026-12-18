// Informational only: sum the same payment amounts shown in the statement.
export function sumPaymentAmounts(payments = []) {
  return payments.reduce((total, payment) => total + Number(payment.amount), 0);
}
