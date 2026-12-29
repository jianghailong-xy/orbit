import { useState, type JSX, type ReactNode } from 'react';
import { DownOutlined, UpOutlined } from '@ant-design/icons';
import { useLocale } from '../lib/locale';
import './OwnerRequest.css';

/**
 * What an ended request asked, folded under its one-line summary: answering a card must not be the moment its
 * content becomes unreadable. Closed by default, as the other receipts are, and drawn only once opened, so a
 * conversation full of old requests reads nothing for them.
 */
export function OwnerRequestDetails({ children }: { children: ReactNode }): JSX.Element {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  return (
    <div className={`owner-request-details${open ? ' is-open' : ''}`}>
      <button type="button" className="owner-request-details-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t(open ? 'sessions.approvalCoordinatorHideDetails' : 'sessions.approvalCoordinatorViewDetails')}
        {open ? <UpOutlined aria-hidden="true" /> : <DownOutlined aria-hidden="true" />}
      </button>
      {open ? <div className="owner-request-details-body">{children}</div> : null}
    </div>
  );
}
