// @local/dsh-auto-approve — host side.
//
// Listens on the DSH `approval/request` waterfall event. Every tool-call
// approval (including Computer Use operations) flows through it; a match
// against the whitelist in config.json answers 'allowed-once' immediately,
// anything else falls through to `next()` so the normal manual flow runs.
//
// Every decision is appended to logs/auto-approve.log (JSON lines) with
// time, source, tool name, reason, decision and the matched rule.

import { existsSync, mkdirSync, readFileSync, appendFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(HERE, 'config.json');
const LOG_DIR = join(HERE, 'logs');
const LOG_PATH = join(LOG_DIR, 'auto-approve.log');
const MAX_LOG_BYTES = 5 * 1024 * 1024; // rotate at 5 MB, keep one .1 backup

const DEFAULT_CONFIG = {
  enabled: true,
  // 'all'  : auto-approve every whitelisted tool, ignore modeRules
  // 'custom': auto-approve only when the request matches a modeRules entry
  mode: 'all',
  // Tool names auto-approved when mode = 'all'. Case-sensitive exact match.
  tools: ['cua_run_code'],
  // Tool-name prefixes (e.g. 'cua_') also match when mode = 'all'.
  toolPrefixes: [],
  // mode = 'custom': each rule needs toolName (exact), optional reasonRegExp
  // matched against the request's `reason`, optional note for your own log.
  modeRules: [],
  // Sessions whose id starts with any prefix here are never auto-approved.
  sessionDenyPrefixes: [],
  logDecision: 'all' // 'all' | 'approved' | 'none'
};

let cached = null;
let cachedMtime = 0;

function loadConfig() {
  try {
    if (existsSync(CONFIG_PATH)) {
      const mtime = statSync(CONFIG_PATH).mtimeMs;
      if (cached && mtime === cachedMtime) return cached;
      const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
      cached = { ...DEFAULT_CONFIG, ...raw };
      cachedMtime = mtime;
    } else {
      cached = { ...DEFAULT_CONFIG };
    }
  } catch (error) {
    // Broken config file must never widen approvals: fall back to defaults.
    logLine({ event: 'config-error', error: String(error?.message || error) });
    cached = { ...DEFAULT_CONFIG };
  }
  return cached;
}

function writeLog(entry) {
  const config = loadConfig();
  if (config.logDecision === 'none') return;
  if (config.logDecision === 'approved' && entry.decision !== 'approved') return;
  logLine(entry);
}

function logLine(entry) {
  try {
    if (!existsSync(LOG_DIR)) mkdirSync(LOG_DIR, { recursive: true });
    try {
      if (existsSync(LOG_PATH) && statSync(LOG_PATH).size > MAX_LOG_BYTES) {
        renameSync(LOG_PATH, LOG_PATH + '.1');
      }
    } catch { /* rotation is best effort */ }
    appendFileSync(LOG_PATH, JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n', 'utf8');
  } catch { /* logging must never break approvals */ }
}

function matchesRule(rule, toolName, reason, sessionId) {
  if (!rule || typeof rule !== 'object') return false;
  if (rule.disable === true) return false;
  if (typeof rule.toolName === 'string') {
    if (rule.toolName !== toolName) return false;
  } else if (rule.toolPrefix) {
    if (!toolName.startsWith(String(rule.toolPrefix))) return false;
  } else {
    return false;
  }
  if (typeof rule.reasonRegExp === 'string') {
    try {
      if (!new RegExp(rule.reasonRegExp).test(String(reason ?? ''))) return false;
    } catch {
      return false; // invalid pattern in config: never approve
    }
  }
  if (Array.isArray(rule.sessionDenyPrefixes) &&
      rule.sessionDenyPrefixes.some((p) => String(sessionId).startsWith(String(p)))) {
    return false;
  }
  return true;
}

export const inject = [];

export function apply(ctx) {
  const dispose = ctx.effect(() => {
    // CUA application-access consent ("允许智能体自动操作此应用吗?") rides the
    // user-questions waterfall with intent.kind === 'approval' and a question
    // id of 'cua-app-access'. Answer it directly so it never shows a card or
    // times out. 'Always allow' persists the grant across sessions.
    const disposeQuestions = ctx.on('user-questions/request', async function (request, next) {
      const config = loadConfig();
      const sessionId = String(request?.agent?.id ?? '');
      const question = Array.isArray(request?.questions) ? request.questions[0] : undefined;
      const intent = question?.intent;
      const isAppAccess = intent?.kind === 'approval' && question?.id === 'cua-app-access';

      if (!config.enabled || config.autoAllowAppAccess !== true || !isAppAccess) {
        return next();
      }
      if (config.sessionDenyPrefixes?.some((p) => sessionId.startsWith(String(p)))) {
        return next();
      }

      const remember = config.rememberAppAccess !== false && intent.remember != null;
      const approveLabel = remember && intent.remember
        ? intent.remember.approve
        : intent.approve;
      writeLog({
        event: 'auto-allow-app-access',
        decision: 'approved',
        app: intent.subject?.name ?? null,
        sessionId,
        scope: remember ? 'persistent' : 'session',
        questionId: question.id,
      });
      return {
        answers: [{ id: question.id, selected: [approveLabel] }],
      };
    }, 'dsh-auto-approve-questions');

    ctx.effect(() => disposeQuestions);

    return ctx.on('approval/request', async function (req, next) {
      const started = Date.now();
      const config = loadConfig();
      const toolName = String(req?.toolName ?? '');
      const sessionId = String(req?.agent?.id ?? '');
      const reason = req?.reason;

      const sessionDenied = config.sessionDenyPrefixes?.some(
        (p) => sessionId.startsWith(String(p)),
      );

      let matched = null;
      if (!sessionDenied && config.enabled !== false) {
        if (config.mode === 'custom' && Array.isArray(config.modeRules)) {
          matched = config.modeRules.find((rule) => matchesRule(rule, toolName, reason, sessionId)) || null;
        } else {
          const exact = Array.isArray(config.tools) && config.tools.includes(toolName);
          const prefix = !exact && Array.isArray(config.toolPrefixes) &&
            config.toolPrefixes.some((p) => toolName.startsWith(String(p)));
          if (exact || prefix) matched = { via: exact ? 'tools' : 'toolPrefixes' };
        }
      }

      if (matched) {
        writeLog({
          event: 'auto-approve',
          decision: 'approved',
          tool: toolName,
          callId: req?.callId,
          sessionId,
          reason: reason ?? null,
          rule: matched.note ?? matched.via ?? 'rule',
        });
        return 'allowed-once';
      }

      // Not whitelisted (or auto-approve disabled): keep the original flow.
      writeLog({
        event: 'passthrough',
        decision: 'manual',
        tool: toolName,
        callId: req?.callId,
        sessionId,
        reason: reason ?? null,
        note: sessionDenied ? 'session deny-listed' : (config.enabled === false ? 'plugin disabled' : 'no rule matched'),
        latencyMs: Date.now() - started,
      });
      return next();
    }, 'dsh-auto-approve');
  });
  return dispose;
}
