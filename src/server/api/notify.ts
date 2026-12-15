import type { NextRequest } from 'next/server';
import { audit } from '../audit';
import { currentActor } from '../auth/context';
import { can } from '../auth/permissions';
import { serverMode } from '../config';
import { getNotifyChannels, setCompanyNotify, setUserNotify } from '../notify/outbound';
import type { Route } from './routes';

const json = (data: unknown, status = 200) => Response.json(data, { status });
async function body(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const notifyRoutes: Route[] = [
  ['GET', 'notify/channels', async () => {
    if (!serverMode()) return json({ mode: 'personal', company: { slack: false, teams: false, canManage: false }, user: { slack: false, teams: false, email: false } });
    const actor = currentActor();
    const userId = actor?.kind === 'user' ? actor.userId : null;
    return json({ mode: 'server', ...(await getNotifyChannels(userId, can(actor, 'config'))) });
  }, { action: 'read' }],

  // Company Slack/Teams webhooks (admin). URLs are stored in the vault and never returned.
  ['PUT', 'notify/company', async (req) => {
    if (!serverMode()) return json({ error: 'Notification channels are only available in server mode.' }, 400);
    const b = await body(req);
    const res = await setCompanyNotify({ slackUrl: b.slackUrl, teamsUrl: b.teamsUrl, slack: b.slack, teams: b.teams });
    await audit('owner', 'notify.company', null, { slack: res.company.slackConfigured, teams: res.company.teamsConfigured, slackOn: res.company.slack, teamsOn: res.company.teams });
    return json(res);
  }, { action: 'config' }],

  // A person's own Slack/Teams webhook and email preference.
  ['PUT', 'notify/me', async (req) => {
    if (!serverMode()) return json({ error: 'Notification channels are only available in server mode.' }, 400);
    const actor = currentActor();
    if (!actor || actor.kind !== 'user' || !actor.userId) return json({ error: 'Sign in as a person to change your notification preferences.' }, 400);
    const b = await body(req);
    const res = await setUserNotify(actor.userId, { slackUrl: b.slackUrl, teamsUrl: b.teamsUrl, slack: b.slack, teams: b.teams, email: b.email });
    await audit('owner', 'notify.me', actor.userId, { slack: res.user.slackConfigured, teams: res.user.teamsConfigured, email: res.user.email });
    return json(res);
  }, { action: 'tokens' }],
];
