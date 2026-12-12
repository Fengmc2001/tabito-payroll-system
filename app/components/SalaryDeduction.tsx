'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ApiClientError, apiRequest } from '../lib/api-client';
import { CurrencyCode, ManagedUser, MonthlyDeduction, monthlySettlement, SalaryRecord } from '../lib/payroll';
import { useModalFocus, useUnsavedChanges } from './interaction-guards';
import { Field } from './form-controls';
import { Money } from './payroll-ui';
import styles from './SalaryDeduction.module.css';

export function DeductionSummary({ deduction, records }: {
  deduction?: MonthlyDeduction | null; records: SalaryRecord[];
}) {
  if (!deduction || deduction.amount <= 0) return null;
  const { currency, amount, month, reason, userId } = deduction;
  const { gross, applied, net, remaining } = monthlySettlement(
    records.filter(r => r.userId === userId && r.workDate.startsWith(month + '-')), deduction,
  );
  return <section className={`deduction-summary ${styles.summary}`} aria-label="本月控除">
    <header>
      <h2>本月控除 <time dateTime={month}>{month}</time></h2>
      <strong><Money amount={amount} currency={currency} /></strong>
    </header>
    <p className={styles.reason}><span>控除理由</span>{reason}</p>
    <div className={styles.amounts}>
      <span>已通过原额 <Money amount={gross[currency]} currency={currency} /></span>
      <span>已控除 <Money amount={-applied[currency] || 0} currency={currency} /></span>
      <strong>实发 <Money amount={net[currency]} currency={currency} /></strong>
    </div>
    {remaining > 0 && <PendingAmount amount={remaining} currency={currency} />}
  </section>;
}

function PendingAmount({ amount, currency }: { amount: number; currency: CurrencyCode }) {
  return <p className={styles.pending}>
    待控除 <Money amount={amount} currency={currency} />，当月同币种工资通过审核后自动扣除，不跨月。
  </p>;
}

export function DeductionDialog({ target, isSelf, month, records, deduction, onClose, onRefresh }: {
  target: ManagedUser; isSelf: boolean; month: string; records: SalaryRecord[]; deduction: MonthlyDeduction | null;
  onClose: () => void; onRefresh: () => Promise<void>;
}) {
  // Keep the version from when the editor opened, even if the parent refreshes.
  const [original] = useState(deduction);
  const prior = original?.amount ? original : null;
  const [currency, setCurrency] = useState<CurrencyCode>(prior?.currency ??
    (records.length > 0 && records.every(r => r.currency === 'CNY') ? 'CNY' : 'JPY'));
  const [amount, setAmount] = useState(prior ? String(prior.amount) : '');
  const [reason, setReason] = useState(prior?.reason ?? '');
  const [removing, setRemoving] = useState(false);
  const [removalReason, setRemovalReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const close = () => {
    onClose();
    if (stale) void onRefresh();
  };
  const ref = useModalFocus(close, busy);
  const next = removing ? 0 : Number(amount);
  const selectedCurrency = removing && prior ? prior.currency : currency;
  const note = (removing ? removalReason : reason).trim();
  const valid = removing || (/^[0-9]{1,9}$/.test(amount) && next > 0);
  const changed = next !== (prior?.amount ?? 0) || note !== (prior?.reason ?? '') || (!!prior && currency !== prior.currency);
  const disabled = busy || stale;
  const canSave = valid && changed && !!note && !disabled;
  const { gross, net, remaining } = monthlySettlement(records, {
    userId: target.id, month, currency: selectedCurrency, amount: valid ? next : 0, reason: note, updatedAt: original?.updatedAt ?? '',
  });
  useUnsavedChanges(changed && !stale, busy);
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending.current || !canSave) return;
    sending.current = true;
    setBusy(true);
    let saved = false;
    try {
      await apiRequest('/api/monthly-deductions', {
        method: 'PATCH',
        body: { userId: target.id, month, currency: selectedCurrency, amount: next, reason: note, expectedUpdatedAt: original?.updatedAt ?? null },
      });
      saved = true;
      await onRefresh();
      onClose();
    } catch (cause) {
      if (saved || (cause instanceof ApiClientError && [403, 404, 409].includes(cause.status))) setStale(true);
      setError(saved ? '控除已更新，请关闭后刷新页面。' : cause instanceof Error ? cause.message : '保存失败，请刷新后重试。');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const title = removing ? '撤销月度控除' : prior ? '修改月度控除' : '设置月度控除';
  return createPortal(<div className="modal-backdrop">
    <section ref={ref} className={`small-modal deduction-dialog ${styles.dialog}`} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="deduction-title">
      <header><h2 id="deduction-title">{title}</h2><button type="button" className="icon-button" aria-label="关闭控除" disabled={busy} onClick={close}>×</button></header>
      <form onSubmit={submit}>
        <div className={styles.context}>
          <div><strong>{target.displayName || target.email}{isSelf && '（本人）'}</strong><time dateTime={month}>{month}</time></div>
          {prior && <p>当前控除 <Money amount={prior.amount} currency={prior.currency} /> · {prior.reason}</p>}
        </div>
        {!removing && <div className={styles.fields}>
          <Field label="币种" required>
            <select aria-label="控除币种" value={currency} disabled={disabled}
              onChange={event => { setCurrency(event.target.value as CurrencyCode); setError(''); }}>
              <option value="JPY">日元 JPY</option><option value="CNY">人民币 CNY</option>
            </select>
          </Field>
          <Field label="控除金额" required>
            <input aria-label="控除金额" type="text" inputMode="numeric" required placeholder="请输入整数" value={amount}
              aria-invalid={!!amount && !valid} disabled={disabled}
              onChange={event => { setAmount(event.target.value.normalize('NFKC')); setError(''); }} />
          </Field>
          {amount && !valid && <small className="review-reject-error" role="alert">请输入 1 至 999,999,999 的整数。</small>}
        </div>}
        <Field label={removing ? '撤销理由' : '控除理由'} required>
          <textarea aria-label={removing ? '撤销理由' : '控除理由'} required rows={2} maxLength={300}
            value={removing ? removalReason : reason} disabled={disabled} placeholder={removing ? '请说明撤销原因' : '例如，年金或保险费'}
            onChange={event => { (removing ? setRemovalReason : setReason)(event.target.value); setError(''); }} />
        </Field>
        <div className={`deduction-preview ${styles.preview}`} aria-live="polite">
          <div>已通过原额 <Money amount={gross[selectedCurrency]} currency={selectedCurrency} /></div>
          <div>调整后实发 {valid ? <Money amount={net[selectedCurrency]} currency={selectedCurrency} /> : <span>—</span>}</div>
          {remaining > 0 && <PendingAmount amount={remaining} currency={selectedCurrency} />}
        </div>
        <p className="dialog-help">{isSelf ? (removing ? '撤销后，本人当月的控除栏将隐藏。' : '保存后，可在「本人申报」中查看当月控除和实发金额。')
          : removing ? '撤销后，老师的月度控除栏将隐藏。'
          : prior ? '保存后将替换该员工本月的控除金额、币种和理由。' : '可在申报前设置。保存后，老师即可看到当月控除金额和理由。'}</p>
        {error && <p className="review-reject-error" role="alert">{error}</p>}
        <footer>
          {prior && !stale && <button type="button" disabled={busy} className={styles.toggle} onClick={() => { setRemoving(!removing); setError(''); }}>{removing ? '返回修改' : '撤销控除'}</button>}
          <button type="button" className="secondary-button" disabled={busy} onClick={close}>{stale ? '关闭并刷新' : '取消'}</button>
          {!stale && <button type="submit" className="primary-button" disabled={!canSave}>{busy ? '保存中…' : removing ? '确认撤销' : '保存控除'}</button>}
        </footer>
      </form>
    </section>
  </div>, document.body);
}
