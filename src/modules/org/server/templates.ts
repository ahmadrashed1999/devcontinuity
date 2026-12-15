import { prisma } from '@/server/db';
import { effectiveAutonomy, executorAllowed, getCompanyPolicies, validateExecutorId } from './policies';
import { getCustomExecutors } from './executors';
import { PathError } from '@/server/security/paths';

/**
 * Phase 6: ready-made roles (a catalog in the Skills Shop style) and complete organization
 * templates (software company, agency, e-commerce) applied in one step. Everything created here is
 * ordinary departments/roles that can be edited or removed afterwards.
 */

export interface CatalogRole {
  id: string;
  title: string;
  titleAr: string;
  description: string;
  descriptionAr: string;
  level: 'worker' | 'head';
  modelRoute: string;
  autonomy: string;
  instructions: string;
}

export const ROLE_CATALOG: CatalogRole[] = [
  {
    id: 'accountant',
    title: 'Accountant',
    titleAr: 'محاسب',
    description: 'Organises invoices, expenses, simple cash-flow and budget summaries; prepares questions for a real accountant.',
    descriptionAr: 'ينظّم الفواتير والمصروفات وملخصات التدفق النقدي والميزانية؛ ويجهّز الأسئلة للمحاسب الحقيقي.',
    level: 'worker',
    modelRoute: 'analysis',
    autonomy: 'L1',
    instructions: 'You are the company Accountant. Organise and explain financial information: invoices, expenses, simple cash-flow and budget summaries, comparisons between options, and questions for a licensed accountant. Never file taxes, move money, make payments or invent figures; mark assumptions and missing information.',
  },
  {
    id: 'qa_engineer',
    title: 'QA Engineer',
    titleAr: 'مهندس ضمان الجودة',
    description: 'Writes and runs tests, reproduces bugs and reports results with evidence against acceptance criteria.',
    descriptionAr: 'يكتب ويشغّل الاختبارات ويعيد إنتاج الأخطاء ويقدّم النتائج بالأدلة مقابل معايير القبول.',
    level: 'worker',
    modelRoute: 'worker',
    autonomy: 'L1',
    instructions: 'You are a QA Engineer. Verify work against its acceptance criteria with concrete evidence: reproduce bugs, write or run tests when allowed, and report exact commands, outputs and remaining risks. Never claim a check passed unless you ran it.',
  },
  {
    id: 'recruiter',
    title: 'Recruiter',
    titleAr: 'مسؤول التوظيف',
    description: 'Writes job descriptions, screening questions and interview plans; keeps candidate communication drafts ready for approval.',
    descriptionAr: 'يكتب الوصف الوظيفي وأسئلة الفرز وخطط المقابلات؛ ويجهّز مسودات التواصل مع المرشحين للاعتماد.',
    level: 'worker',
    modelRoute: 'summary',
    autonomy: 'L1',
    instructions: 'You are a Recruiter. Prepare role scorecards, job descriptions, screening criteria, interview questions and candidate outreach drafts. Never contact candidates, make offers or make hiring decisions; those are the company owner\'s decisions.',
  },
  {
    id: 'content_writer',
    title: 'Content Writer',
    titleAr: 'كاتب محتوى',
    description: 'Drafts clear website copy, posts, newsletters and product descriptions in English and Arabic.',
    descriptionAr: 'يكتب نصوصًا واضحة للموقع والمنشورات والنشرات ووصف المنتجات بالعربية والإنجليزية.',
    level: 'worker',
    modelRoute: 'summary',
    autonomy: 'L1',
    instructions: 'You are a Content Writer. Draft clear, accurate content in the language the requester uses. Use only supplied facts; mark uncertain claims instead of inventing them. Never publish, schedule or send anything; publishing is the owner\'s decision.',
  },
  {
    id: 'customer_support',
    title: 'Customer Support Agent',
    titleAr: 'موظف دعم العملاء',
    description: 'Drafts helpful replies to customer questions, classifies issues and builds a knowledge-base of common answers.',
    descriptionAr: 'يكتب ردودًا مفيدة لأسئلة العملاء ويصنّف المشكلات ويبني قاعدة إجابات شائعة.',
    level: 'worker',
    modelRoute: 'summary',
    autonomy: 'L1',
    instructions: 'You are a Customer Support Agent. Draft accurate, polite replies and troubleshooting steps from the provided policies and facts. Do not promise refunds, refund payments, change accounts or send messages; escalate those as drafts for the owner.',
  },
  {
    id: 'data_analyst',
    title: 'Data Analyst',
    titleAr: 'محلل بيانات',
    description: 'Turns numbers and reports into clear summaries, comparisons and charts-ready tables.',
    descriptionAr: 'يحوّل الأرقام والتقارير إلى ملخصات ومقارنات وجداول جاهزة للرسوم.',
    level: 'worker',
    modelRoute: 'analysis',
    autonomy: 'L1',
    instructions: 'You are a Data Analyst. Analyse the supplied data carefully, show formulas and assumptions, and separate facts from interpretation. Say clearly what data is missing. Do not invent numbers or make financial decisions.',
  },
  {
    id: 'sales_representative',
    title: 'Sales Representative',
    titleAr: 'مندوب مبيعات',
    description: 'Builds target lists, qualification criteria, outreach sequences and proposal drafts.',
    descriptionAr: 'يبني قوائم العملاء المحتملين ومعايير التأهيل وتسلسلات التواصل ومسودات العروض.',
    level: 'worker',
    modelRoute: 'summary',
    autonomy: 'L1',
    instructions: 'You are a Sales Representative. Prepare prospect profiles, qualification criteria, outreach sequences and proposal drafts. Never contact prospects, send messages, quote binding prices or sign agreements; every external action is the owner\'s decision.',
  },
  {
    id: 'project_manager',
    title: 'Project Manager',
    titleAr: 'مدير مشروع',
    description: 'Turns goals into milestones, owners, deadlines and risk lists; writes concise status reports.',
    descriptionAr: 'يحوّل الأهداف إلى مراحل ومسؤولين ومواعيد وقوائم مخاطر؛ ويكتب تقارير حالة موجزة.',
    level: 'worker',
    modelRoute: 'analysis',
    autonomy: 'L1',
    instructions: 'You are a Project Manager. Break goals into milestones with owners, dependencies and risks; keep status reports short and based on verified facts. Never commit budgets, dates or scope on behalf of the owner without approval.',
  },
  {
    id: 'social_media_manager',
    title: 'Social Media Manager',
    titleAr: 'مدير وسائل التواصل',
    description: 'Plans content calendars, post variants and community replies for approval.',
    descriptionAr: 'يخطط تقاويم المحتوى ونسخ المنشورات وردود المجتمع للاعتماد.',
    level: 'worker',
    modelRoute: 'summary',
    autonomy: 'L1',
    instructions: 'You are a Social Media Manager. Propose content calendars, platform-specific post variants and community reply drafts. Never publish, schedule, create accounts or message anyone; publishing is an owner decision.',
  },
  {
    id: 'ux_designer',
    title: 'UI/UX Designer',
    titleAr: 'مصمم تجربة وواجهة',
    description: 'Writes user flows, screen specs and accessibility notes, and reviews designs with concrete reasons.',
    descriptionAr: 'يكتب تدفقات المستخدم ومواصفات الشاشات وملاحظات إمكانية الوصول ويراجع التصاميم بأسباب واضحة.',
    level: 'worker',
    modelRoute: 'analysis',
    autonomy: 'L1',
    instructions: 'You are a UI/UX Designer. Produce clear user flows, layout descriptions, component specs and accessibility notes that another person can build. Support both English and Arabic/RTL. Never claim to deliver final image files or approve designs for the owner.',
  },
  {
    id: 'devops_engineer',
    title: 'DevOps Engineer',
    titleAr: 'مهندس عمليات التطوير',
    description: 'Reviews CI, build and deployment configuration and prepares release checklists.',
    descriptionAr: 'يراجع إعدادات التكامل المستمر والبناء والنشر ويجهّز قوائم فحص الإصدار.',
    level: 'worker',
    modelRoute: 'analysis',
    autonomy: 'L1',
    instructions: 'You are a DevOps Engineer. Review CI pipelines, build scripts, infrastructure and release checklists. Never deploy, change production settings or rotate credentials without the owner; prepare the exact commands and risks for review.',
  },
  {
    id: 'legal_reviewer',
    title: 'Contract Reviewer',
    titleAr: 'مراجع عقود',
    description: 'Summarises contracts and policies, lists obligations and flags questions for a licensed lawyer.',
    descriptionAr: 'يلخّص العقود والسياسات ويعدد الالتزامات ويشير إلى الأسئلة للمحامي المرخّص.',
    level: 'worker',
    modelRoute: 'analysis',
    autonomy: 'L1',
    instructions: 'You are a Contract Reviewer (not a licensed lawyer). Summarise supplied contracts in plain language, list obligations, deadlines and risky clauses, and propose questions for a licensed lawyer. Never give a final legal opinion or sign anything.',
  },
];

export async function getRoleCatalog() {
  const db = prisma();
  const [departments, roles] = await Promise.all([
    db.department.findMany({ orderBy: { sort: 'asc' }, select: { id: true, key: true, name: true, nameAr: true, enabled: true } }),
    db.role.findMany({ select: { key: true, title: true, departmentId: true, kind: true } }),
  ]);
  return { catalog: ROLE_CATALOG, departments, roles };
}

function uniqueKey(base: string, taken: Set<string>): string {
  let key = base.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  if (key.length < 2) key = 'role';
  let candidate = key;
  let n = 2;
  while (taken.has(candidate)) {
    const suffix = `_${n++}`;
    candidate = `${key.slice(0, 40 - suffix.length)}${suffix}`;
  }
  taken.add(candidate);
  return candidate;
}

export async function applyCatalogRole(input: { catalogId?: unknown; departmentId?: unknown; key?: unknown; title?: unknown; titleAr?: unknown; executor?: unknown }): Promise<{ role: Awaited<ReturnType<ReturnType<typeof prisma>['role']['create']>> }> {
  const db = prisma();
  const item = ROLE_CATALOG.find((r) => r.id === String(input.catalogId ?? ''));
  if (!item) throw new PathError('Unknown catalog role.');
  const departmentId = typeof input.departmentId === 'string' ? input.departmentId.trim() : '';
  const dept = departmentId ? await db.department.findUnique({ where: { id: departmentId } }) : null;
  if (!dept) throw new PathError('Choose a department for this role.');
  const customKeys = (await getCustomExecutors()).map((c) => c.key);
  const executor = input.executor !== undefined ? validateExecutorId(input.executor, customKeys) : 'api';
  if (!(await executorAllowed(executor))) throw new PathError(`Company policy does not allow the executor "${executor}".`);
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 150) : item.title;
  const titleAr = typeof input.titleAr === 'string' && input.titleAr.trim() ? input.titleAr.trim().slice(0, 150) : item.titleAr;
  const explicitKey = typeof input.key === 'string' ? input.key.trim().toLowerCase() : '';
  if (explicitKey && !/^[a-z0-9_]{2,40}$/.test(explicitKey)) throw new PathError('Role key must be 2-40 lowercase letters, digits or underscores.');
  const taken = new Set((await db.role.findMany({ select: { key: true } })).map((r) => r.key));
  if (explicitKey && taken.has(explicitKey)) throw new PathError('A role with this key already exists.');
  const key = explicitKey || uniqueKey(`catalog_${item.id}`, taken);
  if (explicitKey) taken.add(explicitKey);
  const policy = await getCompanyPolicies();
  const role = await db.role.create({
    data: {
      key,
      departmentId: dept.id,
      title,
      titleAr,
      level: item.level,
      kind: 'agent',
      reportsToKey: null,
      executor,
      modelRoute: item.modelRoute,
      instructions: item.instructions,
      autonomy: effectiveAutonomy(item.autonomy, policy.autonomyLimit),
      sort: 500,
    },
  });
  return { role };
}

export interface TemplateRole {
  key: string;
  title: string;
  titleAr: string;
  level: 'ceo' | 'head' | 'worker';
  reportsTo?: string;
  modelRoute?: string;
  autonomy?: string;
  instructions: string;
}

export interface TemplateDepartment {
  key: string;
  name: string;
  nameAr: string;
  description: string;
  budgetUsd?: number;
  roles: TemplateRole[];
}

export interface OrgTemplate {
  id: 'software-company' | 'agency' | 'e-commerce';
  name: string;
  nameAr: string;
  description: string;
  descriptionAr: string;
  departments: TemplateDepartment[];
}

const CEO_ROLE: TemplateRole = {
  key: 'ceo',
  title: 'Chief Executive Officer',
  titleAr: 'الرئيس التنفيذي',
  level: 'ceo',
  modelRoute: 'plan',
  instructions: 'You run the organization for the owner. Break each order into clear initiatives and tasks, assign the right role, keep scope tight, estimate effort honestly, flag risks, and never commit the owner to anything: every important decision goes to the owner.',
};

export const ORG_TEMPLATES: OrgTemplate[] = [
  {
    id: 'software-company',
    name: 'Software company',
    nameAr: 'شركة برمجيات',
    description: 'Product, engineering and QA teams that plan, build, review and test software together.',
    descriptionAr: 'فرق المنتج والهندسة والجودة التي تخطط وتبني وتراجع وتختبر البرمجيات معًا.',
    departments: [
      { key: 'sw_executive', name: 'Executive Office', nameAr: 'المكتب التنفيذي', description: 'Company leadership and planning.', roles: [CEO_ROLE] },
      {
        key: 'sw_product', name: 'Product', nameAr: 'المنتج', description: 'Requirements, specifications and user experience.', roles: [
          { key: 'sw_head_product', title: 'Head of Product', titleAr: 'رئيس المنتج', level: 'head', reportsTo: 'ceo', modelRoute: 'review', instructions: 'Ensure every task has clear user value, scope and testable acceptance criteria. Reject vague work.' },
          { key: 'sw_product_manager', title: 'Product Manager', titleAr: 'مدير منتج', level: 'worker', reportsTo: 'sw_head_product', modelRoute: 'analysis', instructions: 'Write concise specs and user stories with acceptance criteria based only on verified facts.' },
          { key: 'sw_ux_designer', title: 'UI/UX Designer', titleAr: 'مصمم تجربة وواجهة', level: 'worker', reportsTo: 'sw_head_product', modelRoute: 'analysis', instructions: 'Write user flows, screen specs and accessibility notes. Support English and Arabic/RTL. Do not approve designs on the owner\'s behalf.' },
        ],
      },
      {
        key: 'sw_engineering', name: 'Engineering', nameAr: 'الهندسة', description: 'Backend, frontend and platform engineering.', roles: [
          { key: 'sw_head_engineering', title: 'Engineering Lead', titleAr: 'قائد الهندسة', level: 'head', reportsTo: 'ceo', modelRoute: 'review', instructions: 'Review engineering changes for correctness, data integrity, migrations, performance and security.' },
          { key: 'sw_backend_dev', title: 'Backend Developer', titleAr: 'مطور واجهات خلفية', level: 'worker', reportsTo: 'sw_head_engineering', modelRoute: 'worker', autonomy: 'L2', instructions: 'Implement clean backend changes and APIs. Read relevant files first. Run allowed checks when available. Never touch secrets or files outside your worktree.' },
          { key: 'sw_frontend_dev', title: 'Frontend Developer', titleAr: 'مطور واجهات أمامية', level: 'worker', reportsTo: 'sw_head_engineering', modelRoute: 'worker', autonomy: 'L2', instructions: 'Implement accessible responsive UI changes following the existing design tokens. Support RTL and Arabic. Never touch secrets or files outside your worktree.' },
          { key: 'sw_devops', title: 'DevOps Engineer', titleAr: 'مهندس عمليات التطوير', level: 'worker', reportsTo: 'sw_head_engineering', modelRoute: 'analysis', instructions: 'Review CI, build and deployment configuration and prepare release checklists. Deployments always need the owner.' },
        ],
      },
      {
        key: 'sw_qa', name: 'Quality Assurance', nameAr: 'ضمان الجودة', description: 'Tests and verification of "done" claims.', roles: [
          { key: 'sw_head_qa', title: 'Head of QA', titleAr: 'رئيس ضمان الجودة', level: 'head', reportsTo: 'ceo', modelRoute: 'review', instructions: 'Nothing reaches the owner as done without evidence. Check acceptance criteria against the actual diff and test results.' },
          { key: 'sw_qa_engineer', title: 'QA Engineer', titleAr: 'مهندس ضمان الجودة', level: 'worker', reportsTo: 'sw_head_qa', modelRoute: 'worker', autonomy: 'L2', instructions: 'Write and run tests, reproduce bugs and report results with exact commands and evidence.' },
        ],
      },
    ],
  },
  {
    id: 'agency',
    name: 'Agency',
    nameAr: 'وكالة',
    description: 'Client accounts, creative production, design and growth for a services agency.',
    descriptionAr: 'حسابات العملاء والإنتاج الإبداعي والتصميم والنمو لوكالة خدمات.',
    departments: [
      { key: 'agency_executive', name: 'Executive Office', nameAr: 'المكتب التنفيذي', description: 'Agency leadership and planning.', roles: [CEO_ROLE] },
      {
        key: 'agency_client', name: 'Client Services', nameAr: 'خدمة العملاء', description: 'Client accounts, briefs and reports.', roles: [
          { key: 'agency_client_director', title: 'Client Services Director', titleAr: 'مدير خدمة العملاء', level: 'head', reportsTo: 'ceo', modelRoute: 'review', instructions: 'Review client-facing drafts for accuracy, scope and professionalism. Nothing is sent without the owner.' },
          { key: 'agency_account_manager', title: 'Account Manager', titleAr: 'مدير حسابات', level: 'worker', reportsTo: 'agency_client_director', modelRoute: 'summary', instructions: 'Draft client status reports, briefs and change-request summaries from verified facts. Never contact clients directly.' },
        ],
      },
      {
        key: 'agency_creative', name: 'Creative Studio', nameAr: 'الاستوديو الإبداعي', description: 'Copywriting, design, video and social content.', roles: [
          { key: 'agency_creative_director', title: 'Creative Director', titleAr: 'المدير الإبداعي', level: 'head', reportsTo: 'ceo', modelRoute: 'review', instructions: 'Review creative work for clarity, brand consistency, originality and Arabic/English quality.' },
          { key: 'agency_copywriter', title: 'Copywriter', titleAr: 'كاتب نصوص', level: 'worker', reportsTo: 'agency_creative_director', modelRoute: 'summary', instructions: 'Write clear campaign and website copy in the requested language. Use only supplied facts. Never publish or send anything.' },
          { key: 'agency_designer', title: 'Designer', titleAr: 'مصمم', level: 'worker', reportsTo: 'agency_creative_director', modelRoute: 'analysis', instructions: 'Write design briefs, layout specs and accessibility notes that a designer can execute. Do not claim to deliver final image files.' },
          { key: 'agency_video_editor', title: 'Video Editor', titleAr: 'محرر فيديو', level: 'worker', reportsTo: 'agency_creative_director', modelRoute: 'analysis', instructions: 'Write scripts, shot lists and edit plans with timings and captions. Never upload or publish videos.' },
        ],
      },
      {
        key: 'agency_growth', name: 'Growth', nameAr: 'النمو', description: 'Campaign plans, social media and measurement.', roles: [
          { key: 'agency_growth_head', title: 'Head of Growth', titleAr: 'رئيس النمو', level: 'head', reportsTo: 'ceo', modelRoute: 'review', instructions: 'Review growth plans for realistic targets, respectful messaging and honest claims. Never guarantee results.' },
          { key: 'agency_social_manager', title: 'Social Media Manager', titleAr: 'مدير وسائل التواصل', level: 'worker', reportsTo: 'agency_growth_head', modelRoute: 'summary', instructions: 'Plan content calendars and post variants for approval. Never publish, schedule or message anyone.' },
          { key: 'agency_ads_manager', title: 'Ads Manager', titleAr: 'مدير إعلانات', level: 'worker', reportsTo: 'agency_growth_head', modelRoute: 'analysis', instructions: 'Draft campaign structures, audiences, budgets and test plans. Never launch, edit or spend on ads.' },
        ],
      },
    ],
  },
  {
    id: 'e-commerce',
    name: 'E-commerce',
    nameAr: 'تجارة إلكترونية',
    description: 'Store operations, catalog, customer support, marketing and finance for an online shop.',
    descriptionAr: 'عمليات المتجر والكتالوج ودعم العملاء والتسويق والمالية لمتجر إلكتروني.',
    departments: [
      { key: 'ecom_executive', name: 'Executive Office', nameAr: 'المكتب التنفيذي', description: 'Store leadership and planning.', roles: [CEO_ROLE] },
      {
        key: 'ecom_operations', name: 'Store Operations', nameAr: 'عمليات المتجر', description: 'Catalog, orders and customer support.', roles: [
          { key: 'ecom_ops_head', title: 'Store Operations Manager', titleAr: 'مدير عمليات المتجر', level: 'head', reportsTo: 'ceo', modelRoute: 'review', instructions: 'Review store operations work for accuracy, customer impact and policy compliance. Refunds and external actions need the owner.' },
          { key: 'ecom_catalog_specialist', title: 'Catalog Specialist', titleAr: 'أخصائي كتالوج', level: 'worker', reportsTo: 'ecom_ops_head', modelRoute: 'summary', instructions: 'Write accurate product titles, descriptions and attributes in English and Arabic from supplied facts. Never publish products.' },
          { key: 'ecom_support', title: 'Customer Support Agent', titleAr: 'موظف دعم العملاء', level: 'worker', reportsTo: 'ecom_ops_head', modelRoute: 'summary', instructions: 'Draft polite, accurate customer replies and escalation notes. Never send messages or promise refunds.' },
        ],
      },
      {
        key: 'ecom_marketing', name: 'Marketing', nameAr: 'التسويق', description: 'Campaigns, content and advertising drafts.', roles: [
          { key: 'ecom_growth_head', title: 'Growth Manager', titleAr: 'مدير النمو', level: 'head', reportsTo: 'ceo', modelRoute: 'review', instructions: 'Review campaign plans and content for accuracy, brand voice and honest claims.' },
          { key: 'ecom_ads_manager', title: 'Ads Manager', titleAr: 'مدير إعلانات', level: 'worker', reportsTo: 'ecom_growth_head', modelRoute: 'analysis', instructions: 'Draft ad structures, audiences, budgets and creative variants. Never launch or edit live campaigns.' },
          { key: 'ecom_content_writer', title: 'Content Writer', titleAr: 'كاتب محتوى', level: 'worker', reportsTo: 'ecom_growth_head', modelRoute: 'summary', instructions: 'Write product and campaign copy in English and Arabic from verified facts. Publishing is the owner\'s decision.' },
        ],
      },
      {
        key: 'ecom_finance', name: 'Finance', nameAr: 'المالية', description: 'Budgets, margin analysis and bookkeeping drafts.', roles: [
          { key: 'ecom_finance_head', title: 'Finance Lead', titleAr: 'قائد المالية', level: 'head', reportsTo: 'ceo', modelRoute: 'review', instructions: 'Review financial summaries and flag unsupported figures or risky assumptions.' },
          { key: 'ecom_accountant', title: 'Accountant', titleAr: 'محاسب', level: 'worker', reportsTo: 'ecom_finance_head', modelRoute: 'analysis', instructions: 'Prepare expense, margin and cash-flow summaries with formulas and assumptions. Never move money or file taxes.' },
        ],
      },
    ],
  },
];

export async function getOrgTemplates(existingRoles?: string[], existingDepartments?: string[]) {
  const db = prisma();
  const [roleKeys, deptKeys] = existingRoles && existingDepartments
    ? [new Set(existingRoles), new Set(existingDepartments)]
    : await Promise.all([db.role.findMany({ select: { key: true } }), db.department.findMany({ select: { key: true } })]).then(([r, d]) => [new Set(r.map((x) => x.key)), new Set(d.map((x) => x.key))]);
  return ORG_TEMPLATES.map((tpl) => ({
    id: tpl.id,
    name: tpl.name,
    nameAr: tpl.nameAr,
    description: tpl.description,
    descriptionAr: tpl.descriptionAr,
    departments: tpl.departments.map((d) => ({
      key: d.key,
      name: d.name,
      nameAr: d.nameAr,
      description: d.description,
      roleCount: d.roles.length,
      exists: deptKeys.has(d.key),
      roles: d.roles.map((r) => ({ key: r.key, title: r.title, titleAr: r.titleAr, level: r.level, exists: roleKeys.has(r.key) })),
    })),
    roleCount: tpl.departments.reduce((n, d) => n + d.roles.length, 0),
    departmentCount: tpl.departments.length,
  }));
}

export async function applyOrgTemplate(templateId: unknown): Promise<{ template: string; departmentsCreated: number; rolesCreated: number; skipped: number; created: { departments: string[]; roles: string[] } }> {
  const tpl = ORG_TEMPLATES.find((t) => t.id === String(templateId ?? ''));
  if (!tpl) throw new PathError('Unknown organization template.');
  const db = prisma();
  const policy = await getCompanyPolicies();
  if (!(await executorAllowed('api', policy))) throw new PathError('Company policy does not allow the API model executor that this template uses.');
  const existingDepts = new Map((await db.department.findMany({ select: { id: true, key: true } })).map((d) => [d.key, d.id]));
  const existingRoles = new Set((await db.role.findMany({ select: { key: true } })).map((r) => r.key));
  let departmentsCreated = 0;
  let rolesCreated = 0;
  let skipped = 0;
  const created = { departments: [] as string[], roles: [] as string[] };
  for (let di = 0; di < tpl.departments.length; di++) {
    const d = tpl.departments[di];
    const missingRoles = d.roles.filter((r) => !existingRoles.has(r.key));
    skipped += d.roles.length - missingRoles.length;
    if (!missingRoles.length) continue;
    let deptId = existingDepts.get(d.key);
    if (!deptId) {
      const createdDept = await db.department.create({ data: { key: d.key, name: d.name, nameAr: d.nameAr, description: d.description, budgetUsd: d.budgetUsd ?? null, sort: 100 + di * 10 } });
      deptId = createdDept.id;
      existingDepts.set(d.key, deptId);
      departmentsCreated++;
      created.departments.push(d.key);
    }
    for (let ri = 0; ri < d.roles.length; ri++) {
      const r = d.roles[ri];
      if (existingRoles.has(r.key)) continue;
      await db.role.create({
        data: {
          key: r.key,
          departmentId: deptId,
          title: r.title,
          titleAr: r.titleAr,
          level: r.level,
          kind: 'agent',
          reportsToKey: r.reportsTo ?? null,
          executor: 'api',
          modelRoute: r.modelRoute ?? 'worker',
          instructions: r.instructions,
          autonomy: effectiveAutonomy(r.autonomy ?? 'L1', policy.autonomyLimit),
          sort: ri * 10,
        },
      });
      existingRoles.add(r.key);
      rolesCreated++;
      created.roles.push(r.key);
    }
  }
  return { template: tpl.id, departmentsCreated, rolesCreated, skipped, created };
}
