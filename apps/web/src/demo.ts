/** Fictional design fixtures. Never send these through the command layer. */
export type Contact = {
  id: number;
  name: string;
  role: string;
  company: string;
  initials: string;
  color: string;
  stage: "Customer" | "In conversation" | "New lead";
  owner: string;
  lastContact: string;
  daysAgo: number;
};

export const contacts: Contact[] = [
  {
    id: 1,
    name: "Alex Morgan",
    role: "Founder",
    company: "Forma Studio",
    initials: "AM",
    color: "violet",
    stage: "In conversation",
    owner: "You",
    lastContact: "Today",
    daysAgo: 0,
  },
  {
    id: 2,
    name: "Jamie Park",
    role: "Head of partnerships",
    company: "Orbit Labs",
    initials: "JP",
    color: "blue",
    stage: "Customer",
    owner: "You",
    lastContact: "Yesterday",
    daysAgo: 1,
  },
  {
    id: 3,
    name: "Sam Rivera",
    role: "Operations lead",
    company: "Common Ground",
    initials: "SR",
    color: "peach",
    stage: "New lead",
    owner: "You",
    lastContact: "Dec 3",
    daysAgo: 2,
  },
  {
    id: 4,
    name: "Robin Chen",
    role: "Co-founder",
    company: "Northline",
    initials: "RC",
    color: "green",
    stage: "In conversation",
    owner: "You",
    lastContact: "Dec 2",
    daysAgo: 3,
  },
  {
    id: 5,
    name: "Taylor Brooks",
    role: "Creative director",
    company: "Sunday Office",
    initials: "TB",
    color: "pink",
    stage: "Customer",
    owner: "You",
    lastContact: "Dec 1",
    daysAgo: 4,
  },
  {
    id: 6,
    name: "Casey Lane",
    role: "Managing director",
    company: "Fieldwork",
    initials: "CL",
    color: "sand",
    stage: "New lead",
    owner: "You",
    lastContact: "Nov 28",
    daysAgo: 7,
  },
  {
    id: 7,
    name: "Drew Ellis",
    role: "Product lead",
    company: "Outline",
    initials: "DE",
    color: "blue",
    stage: "In conversation",
    owner: "You",
    lastContact: "Nov 27",
    daysAgo: 8,
  },
];

export const proposals = [
  {
    id: 1,
    contactId: 1,
    record: "Alex Morgan",
    company: "Forma Studio",
    summary: "Update Alex’s role to match the meeting note.",
    field: "Job title",
    before: "Founder",
    after: "Founder & CEO",
    reason: "The fictional meeting note lists Alex as Founder & CEO.",
    source: "Demo meeting note · Dec 5",
    status: "pending" as const,
  },
  {
    id: 2,
    contactId: 3,
    record: "Sam Rivera",
    company: "Common Ground",
    summary: "Move Sam to In conversation after the introduction.",
    field: "Stage",
    before: "New lead",
    after: "In conversation",
    reason: "The fictional introduction note records a first conversation.",
    source: "Demo introduction note · Dec 4",
    status: "pending" as const,
  },
  {
    id: 3,
    contactId: 6,
    record: "Casey Lane",
    company: "Fieldwork",
    summary: "Update Casey’s role from the company note.",
    field: "Job title",
    before: "Managing director",
    after: "Co-founder",
    reason: "A fictional company note describes Casey as a co-founder.",
    source: "Demo company note · Nov 28",
    status: "conflict" as const,
  },
];
