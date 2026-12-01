/**
 * Reviews, conversation comments, and inline review comments for one pull request,
 * with enough edit metadata to ignore a body a non-bot changed.
 * Ordering uses created_at / submitted_at. GraphQL supplies lastEditedAt and editor.
 * If GraphQL fails, a comment whose updated_at differs from created_at is edited
 * with an unknown editor (not trusted). A review body we could not check is not trusted.
 */
import { codexTimestamps, type PullReview } from './merge-gate';

interface Actor { login: string; type?: string | null }
interface Via { slug?: string | null }
interface Edit { lastEditedAt: string | null; editorLogin: string | null; editorType: string | null; threadResolved?: boolean }

const QUERY = `query($owner:String!,$name:String!,$number:Int!,$cursor:String) {
  repository(owner:$owner, name:$name) {
    pullRequest(number:$number) {
      reviews(first:100, after:$cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { databaseId lastEditedAt editor { login __typename } }
      }
    }
  }
}`;

const COMMENT_QUERY = `query($owner:String!,$name:String!,$number:Int!,$cursor:String) {
  repository(owner:$owner, name:$name) {
    pullRequest(number:$number) {
      comments(first:100, after:$cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { databaseId lastEditedAt editor { login __typename } }
      }
    }
  }
}`;

const INLINE_QUERY = `query($owner:String!,$name:String!,$number:Int!,$cursor:String) {
  repository(owner:$owner, name:$name) {
    pullRequest(number:$number) {
      reviewThreads(first:50, after:$cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { isResolved comments(first:100) { nodes { databaseId lastEditedAt editor { login __typename } } } }
      }
    }
  }
}`;

async function rest<T>(token: string | null, path: string): Promise<T> {
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'mindy-merge-gate',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

function asEdit(node: { lastEditedAt?: string | null; editor?: { login?: string | null; __typename?: string | null } | null } | null): Edit {
  return {
    lastEditedAt: node?.lastEditedAt ?? null,
    editorLogin: node?.editor?.login ?? null,
    editorType: node?.editor ? (node.editor.__typename === 'Bot' ? 'Bot' : node.editor.__typename ?? null) : null,
  };
}

async function gql(token: string, query: string, variables: Record<string, unknown>): Promise<unknown> {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'mindy-merge-gate' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GraphQL HTTP ${res.status}`);
  const json = (await res.json()) as { data?: unknown; errors?: unknown[] };
  if (json.errors?.length || !json.data) throw new Error('GraphQL returned no data');
  return json.data;
}

/** databaseId → edit info. Null when GraphQL could not be read. */
export async function fetchCodexEdits(token: string, repo: string, pr: number): Promise<Map<number, Edit> | null> {
  const [owner, name] = repo.split('/');
  if (!owner || !name) return null;
  const map = new Map<number, Edit>();
  try {
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const data = await gql(token, QUERY, { owner, name, number: pr, cursor }) as { repository: { pullRequest: { reviews: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<{ databaseId: number; lastEditedAt?: string | null; editor?: { login?: string | null; __typename?: string | null } | null } | null> } } } };
      const conn = data.repository.pullRequest.reviews;
      for (const node of conn.nodes) if (node?.databaseId) map.set(node.databaseId, asEdit(node));
      if (!conn.pageInfo.hasNextPage) break;
      cursor = conn.pageInfo.endCursor;
    }
    cursor = null;
    for (let page = 0; page < 10; page++) {
      const data = await gql(token, COMMENT_QUERY, { owner, name, number: pr, cursor }) as { repository: { pullRequest: { comments: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<{ databaseId: number; lastEditedAt?: string | null; editor?: { login?: string | null; __typename?: string | null } | null } | null> } } } };
      const conn = data.repository.pullRequest.comments;
      for (const node of conn.nodes) if (node?.databaseId) map.set(node.databaseId, asEdit(node));
      if (!conn.pageInfo.hasNextPage) break;
      cursor = conn.pageInfo.endCursor;
    }
    cursor = null;
    for (let page = 0; page < 10; page++) {
      const data = await gql(token, INLINE_QUERY, { owner, name, number: pr, cursor }) as { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<{ isResolved?: boolean; comments: { nodes: Array<{ databaseId: number; lastEditedAt?: string | null; editor?: { login?: string | null; __typename?: string | null } | null } | null> } } | null> } } } };
      const conn = data.repository.pullRequest.reviewThreads;
      for (const thread of conn.nodes) for (const node of thread?.comments.nodes ?? []) if (node?.databaseId) map.set(node.databaseId, { ...asEdit(node), threadResolved: thread?.isResolved === true });
      if (!conn.pageInfo.hasNextPage) break;
      cursor = conn.pageInfo.endCursor;
    }
    return map;
  } catch (e) {
    console.error(`Codex edit metadata unread (${(e as Error).message}); edited comments are not trusted`);
    return null;
  }
}

function stamp(id: number, created: string | null | undefined, updated: string | null | undefined, edits: Map<number, Edit> | null, uncheckedWithoutGraph: boolean): Pick<PullReview, 'submittedAt' | 'lastEditedAt' | 'editorLogin' | 'editorType' | 'editUnchecked'> {
  const times = codexTimestamps(created, updated);
  const known = edits?.get(id);
  if (edits && known) return { submittedAt: times.submittedAt, lastEditedAt: known.lastEditedAt, editorLogin: known.editorLogin, editorType: known.editorType, editUnchecked: false };
  if (edits && !known) return { submittedAt: times.submittedAt, lastEditedAt: times.lastEditedAt, editorLogin: null, editorType: null, editUnchecked: uncheckedWithoutGraph && !times.lastEditedAt };
  return { submittedAt: times.submittedAt, lastEditedAt: times.lastEditedAt, editorLogin: null, editorType: null, editUnchecked: uncheckedWithoutGraph && !times.lastEditedAt };
}

export async function readCodexThread(token: string | null, repo: string, pr: number): Promise<PullReview[]> {
  const edits = token ? await fetchCodexEdits(token, repo, pr) : null;
  const out: PullReview[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await rest<Array<{ id: number; user: Actor | null; state: string; commit_id: string | null; submitted_at: string | null; body?: string | null; performed_via_github_app?: Via | null }>>(token, `repos/${repo}/pulls/${pr}/reviews?per_page=100&page=${page}`);
    for (const r of batch) {
      if (!r.user || !r.submitted_at) continue;
      out.push({
        login: r.user.login, state: r.state, commitId: r.commit_id, body: r.body ?? '', userType: r.user.type ?? null, appSlug: r.performed_via_github_app?.slug ?? null,
        ...stamp(r.id, r.submitted_at, undefined, edits, true),
      });
    }
    if (batch.length < 100) break;
  }
  for (let page = 1; page <= 10; page++) {
    const batch = await rest<Array<{ id: number; user: Actor | null; body?: string | null; created_at?: string; updated_at?: string; performed_via_github_app?: Via | null }>>(token, `repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`);
    for (const c of batch) {
      if (!c.user || !c.created_at) continue;
      out.push({
        login: c.user.login, state: 'COMMENTED', commitId: null, body: c.body ?? '', userType: c.user.type ?? null, appSlug: c.performed_via_github_app?.slug ?? null,
        ...stamp(c.id, c.created_at, c.updated_at, edits, false),
      });
    }
    if (batch.length < 100) break;
  }
  for (let page = 1; page <= 10; page++) {
    const batch = await rest<Array<{ id: number; user: Actor | null; body?: string | null; commit_id?: string | null; created_at?: string; updated_at?: string; performed_via_github_app?: Via | null }>>(token, `repos/${repo}/pulls/${pr}/comments?per_page=100&page=${page}`);
    for (const c of batch) {
      if (!c.user || !c.created_at) continue;
      const known = edits?.get(c.id);
      out.push({
        login: c.user.login, state: 'COMMENTED', commitId: c.commit_id ?? null, body: c.body ?? '', userType: c.user.type ?? null, appSlug: c.performed_via_github_app?.slug ?? null,
        threadResolved: edits && known && known.threadResolved !== undefined ? known.threadResolved : null,
        ...stamp(c.id, c.created_at, c.updated_at, edits, false),
      });
    }
    if (batch.length < 100) break;
  }
  return out;
}
