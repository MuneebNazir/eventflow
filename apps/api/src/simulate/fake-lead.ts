import { randomInt, randomUUID } from 'node:crypto';

/** A generated lead, as a CRM or form tool would send it. */
export interface FakeLead {
  id: string;
  type: 'lead.created';
  name: string;
  email: string;
  company: string;
  /** Employees. */
  size: number;
  budget: string;
  message: string;
  _simulate?: 'fail_until_replay';
}

const FIRST_NAMES = [
  'Ada',
  'Grace',
  'Alan',
  'Katherine',
  'Linus',
  'Margaret',
  'Dennis',
  'Barbara',
  'Ken',
  'Frances',
  'Edsger',
  'Radia',
];
const LAST_NAMES = [
  'Lovelace',
  'Hopper',
  'Turing',
  'Johnson',
  'Torvalds',
  'Hamilton',
  'Ritchie',
  'Liskov',
  'Thompson',
  'Allen',
  'Dijkstra',
  'Perlman',
];
const COMPANIES: Array<{ name: string; domain: string }> = [
  { name: 'Acme Analytics', domain: 'acme-analytics.io' },
  { name: 'Northwind Logistics', domain: 'northwind.example' },
  { name: 'Globex Health', domain: 'globexhealth.com' },
  { name: 'Initech Software', domain: 'initech.dev' },
  { name: 'Umbrella Retail', domain: 'umbrella-retail.co' },
  { name: 'Hooli Cloud', domain: 'hooli.cloud' },
  { name: 'Stark Fintech', domain: 'starkfin.io' },
  { name: 'Wayne Manufacturing', domain: 'wayne-mfg.com' },
];
const SIZES = [8, 25, 60, 140, 320, 900, 2500];
const BUDGETS = ['5000 USD', '12000 USD', '25000 USD', '60000 USD', ''];
const MESSAGES = [
  'We would like pricing for 50 seats.',
  'Can we book a demo next week?',
  'Looking for a quote for our support team.',
  'Just exploring options for now.',
  'Interested in a trial before we decide.',
  'Please send more information about integrations.',
];

function pick<T>(items: readonly T[]): T {
  return items[randomInt(items.length)] as T;
}

/**
 * A fake lead with a business email and a fresh id (the idempotency key).
 * Generated on the server only: the simulate endpoint takes no text from the
 * caller.
 */
export function fakeLead(
  options: { failUntilReplay?: boolean } = {},
): FakeLead {
  const first = pick(FIRST_NAMES);
  const last = pick(LAST_NAMES);
  const company = pick(COMPANIES);
  const lead: FakeLead = {
    id: `sim_${randomUUID()}`,
    type: 'lead.created',
    name: `${first} ${last}`,
    email: `${first}.${last}@${company.domain}`.toLowerCase(),
    company: company.name,
    size: pick(SIZES),
    budget: pick(BUDGETS),
    message: pick(MESSAGES),
  };
  if (options.failUntilReplay) lead._simulate = 'fail_until_replay';
  return lead;
}
