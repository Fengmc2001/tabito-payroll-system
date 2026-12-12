'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ApiClientError, apiRequest } from '../lib/api-client';
import { CurrencyCode, deductionAmount, netSalary, ReviewSalaryItem, SalaryRecord } from '../lib/payroll';
import { employeeName } from '../lib/review-table';
import { useModalFocus, useUnsavedChanges } from './interaction-guards';
import { Field } from './form-controls';
import { Money } from './payroll-ui';

export function DeductionNotice({ record }: { record: SalaryRecord }) {
  const amount = deductionAmount(record);
  if (!amount) return null;
  return <div className="deduction-notice">
    <div><strong>控除 <Money amount={-amount} currency={record.currency} /></strong>
      <span>原额 <Money amount={record.finalSalary} currency={record.currency} /></span>
      <span>实发 <Money amount={netSalary(record)} currency={record.currency} /></span>
    </div>
    <p>控除理由　{record.deduction?.reason}</p>
  </div>;
}

export function DeductionSummary({ records }: { records: SalaryRecord[] }) {
  const deducted = records.filter(record => deductionAmount(record) > 0);
  if (!deducted.length) return null;
  const currencies: CurrencyCode[] = ['JPY', 'CNY'];
  return <section className="deduction-summary" aria-label="本月控除明细">
    <h2>本月控除 <span>{deducted.length} 笔</span></h2>
    {currencies.map(currency => {
      const entries = deducted.filter(record => record.currency === currency);
      if (!entries.length) return null;
      const total = entries.reduce((sum, record) => sum + deductionAmount(record), 0);
      const gross = records.reduce((sum, record) => record.status === 3 && record.currency === currency ? sum + record.finalSalary : sum, 0);
      return <div className="deduction-summary__group" key={currency}>
        <div className="deduction-summary__amounts">
          <strong>合计控除 <Money amount={-total} currency={currency} /></strong>
          <span>已通过原额 <Money amount={gross} currency={currency} /></span>
          <b>实发 <Money amount={gross - total} currency={currency} /></b>
        </div>
        {entries.map(record => <div className="deduction-summary__row" key={record.id}>
          <time dateTime={record.workDate}>{record.workDate}</time>
          <span>{record.deduction?.reason}</span>
          <Money amount={-deductionAmount(record)} currency={currency} />
        </div>)}
      </div>;
    })}
  </section>;
}

export function DeductionDialog({ item, onClose, onRefresh }: {
  item: ReviewSalaryItem; onClose: () => void; onRefresh: () => Promise<void>;
}) {
  const { record } = item;
  const prior = deductionAmount(record);
  const originalReason = prior ? record.deduction?.reason ?? '' : '';
  const [amount, setAmount] = useState(prior ? String(prior) : '');
  const [reason, setReason] = useState(originalReason);
  const [removing, setRemoving] = useState(false);
  const [removalReason, setRemovalReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const ref = useModalFocus(onClose, busy);
  const next = removing ? 0 : Number(amount);
  const note = (removing ? removalReason : reason).trim();
  const valid = removing || (/^[0-9]+$/.test(amount) && next > 0 && next <= record.finalSalary);
  const changed = next !== prior || note !== originalReason;
  useUnsavedChanges(removing || amount !== (prior ? String(prior) : '') || reason !== originalReason, busy);
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending.current || stale || !valid || !changed || !note) return;
    sending.current = true;
    setBusy(true);
    try {
      await apiRequest('/api/salary-records/' + record.id + '/deduction', {
        method: 'PATCH', body: { amount: next, reason: note, expectedUpdatedAt: record.updatedAt },
      });
      await onRefresh();
      onClose();
    } catch (cause) {
      if (cause instanceof ApiClientError && [403, 404, 409].includes(cause.status)) {
        setStale(true);
        await onRefresh();
      }
      setError(cause instanceof Error ? cause.message : '保存失败，请刷新后重试。');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const title = removing ? '撤销控除' : prior ? '修改控除' : '设置控除';
  return createPortal(<div className="modal-backdrop">
    <section ref={ref} className="small-modal deduction-dialog" tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="deduction-title">
      <header><h2 id="deduction-title">{title}</h2><button type="button" className="icon-button" aria-label="关闭控除" disabled={busy} onClick={onClose}>×</button></header>
      <form onSubmit={submit}>
        <div className="deduction-context">
          <div><strong>{employeeName(item)}</strong><span>{record.workDate}</span></div>
          <p>{record.workContent || record.departmentLabel}</p>
          <div><span>已通过原额</span><Money amount={record.finalSalary} currency={record.currency} /></div>
          {prior > 0 && <p>当前控除 {prior.toLocaleString('zh-CN')} {record.currency} · {originalReason}</p>}
        </div>
        {!removing && <Field label={'控除金额（' + record.currency + '）'} required>
          <input type="text" inputMode="numeric" required maxLength={9} placeholder="请输入整数金额" value={amount}
            aria-invalid={!!amount && !valid} disabled={busy || stale}
            onChange={event => { setAmount(event.target.value.normalize('NFKC')); setError(''); }} />
          {amount && !valid && <small className="review-reject-error" role="alert">请输入 1 至 {record.finalSalary.toLocaleString('zh-CN')} 的整数。</small>}
        </Field>}
        <Field label={removing ? '撤销理由' : '控除理由'} required>
          <textarea required rows={3} maxLength={300} value={removing ? removalReason : reason} disabled={busy || stale}
            placeholder={removing ? '请说明撤销原因' : '例如，12 月年金、保险费'}
            onChange={event => { (removing ? setRemovalReason : setReason)(event.target.value); setError(''); }} />
        </Field>
        <div className="deduction-preview" aria-live="polite">
          <span>调整后实发</span>{valid ? <Money amount={record.finalSalary - next} currency={record.currency} /> : <span>—</span>}
        </div>
        <p className="dialog-help">金额和理由将向本人显示。保存后更新工资汇总，不会操作银行转账。</p>
        {error && <p className="review-reject-error" role="alert">{error}</p>}
        <footer>
          {prior > 0 && !stale && <button type="button" disabled={busy} className="deduction-toggle" onClick={() => { setRemoving(!removing); setError(''); }}>{removing ? '返回修改' : '撤销控除'}</button>}
          <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>{stale ? '关闭' : '取消'}</button>
          {!stale && <button type="submit" className="primary-button" disabled={busy || !valid || !changed || !note}>{busy ? '保存中…' : removing ? '确认撤销' : '保存控除'}</button>}
        </footer>
      </form>
    </section>
  </div>, document.body);
}
