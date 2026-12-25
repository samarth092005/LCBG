import React from 'react';
import { Tag } from '@carbon/react';
import {
  Checkmark,
  CheckmarkOutline,
  Currency,
  ErrorFilled,
  Hourglass,
  Pending,
  TaskComplete,
  Time,
  Warning,
  WarningAlt,
  WarningFilled,
} from '@carbon/icons-react';

const STATUS_MAP: Record<string, { type: any; label: string; Icon: any }> = {
  REQUESTED: { type: 'gray', label: 'Requested', Icon: Time },
  IN_APPROVAL: { type: 'cool-gray', label: 'In approval', Icon: Pending },
  ACTIVE: { type: 'green', label: 'Active', Icon: CheckmarkOutline },
  EXPIRING_SOON: { type: 'magenta', label: 'Expiring soon', Icon: Hourglass },
  PAYMENT_DUE: { type: 'blue', label: 'Payment due', Icon: Currency },
  IN_CLAIM_PERIOD: { type: 'purple', label: 'In claim period', Icon: Warning },
  READY_TO_CLOSE: { type: 'teal', label: 'Ready to close', Icon: TaskComplete },
  OVERDUE_FOR_CLOSURE: { type: 'red', label: 'Overdue for closure', Icon: WarningFilled },
  INVOKED: { type: 'high-contrast', label: 'Invoked', Icon: ErrorFilled },
  CLOSED: { type: 'outline', label: 'Closed', Icon: Checkmark },
  DATA_ISSUE: { type: 'warm-gray', label: 'Data issue', Icon: WarningAlt },
};

export const StatusTag: React.FC<{ status: string }> = ({ status }) => {
  const cfg = STATUS_MAP[status] || { type: 'gray', label: status, Icon: Time };
  const Icon = cfg.Icon;
  return (
    <Tag type={cfg.type} size="sm" renderIcon={Icon}>
      {cfg.label}
    </Tag>
  );
};
