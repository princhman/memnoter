// A stand-in for Linear's API, for tests and local development. It covers only
// what the portal asks for, paginates like Linear and enforces its query limit.
import { createServer } from "node:http";
import { createHmac, randomUUID } from "node:crypto";
import { buildSchema, getNamedType, getOperationAST, graphql, GraphQLError, Kind, parse, TypeInfo, visit, visitWithTypeInfo } from "graphql";

const schema = buildSchema(`
  scalar JSON
  input IDComparator { eq: ID in: [ID!] }
  input StringComparator { eq: String in: [String!] startsWith: String startsWithIgnoreCase: String }
  input StringArrayComparator { some: StringComparator }
  input TeamFilter { id: IDComparator key: StringComparator }
  input TeamCollectionFilter { some: TeamFilter }
  input LabelFilter { name: StringComparator }
  input IssueLabelFilter { name: StringComparator }
  input ProjectLabelFilter { name: StringComparator }
  input IssueFilter { id: IDComparator labels: LabelFilter team: TeamFilter }
  input ProjectFilter { id: IDComparator labels: LabelFilter accessibleTeams: TeamCollectionFilter }
  input RefFilter { id: IDComparator }
  input CustomerFilter { name: StringComparator externalIds: StringArrayComparator }
  input CustomerNeedFilter { id: IDComparator customer: RefFilter issue: RefFilter project: RefFilter }
  input NullableCommentFilter { id: IDComparator null: Boolean }
  input CommentFilter { id: IDComparator body: StringComparator issue: RefFilter parent: NullableCommentFilter user: RefFilter or: [CommentFilter!] }

  type PageInfo { hasNextPage: Boolean! endCursor: String }
  type WorkflowState { id: ID! type: String! }
  type Team { id: ID! key: String! triageEnabled: Boolean! triageIssueState: WorkflowState defaultIssueState: WorkflowState }
  type Label { id: ID! name: String! }
  type ProjectStatus { type: String! }
  type User { id: ID! name: String! app: Boolean! active: Boolean! guest: Boolean! }
  type ActorBot { id: ID }
  type ExternalUser { id: ID! }
  type Reaction { id: ID! emoji: String! createdAt: String! user: User }
  type Comment {
    id: ID! body: String! createdAt: String! editedAt: String parent: Comment user: User botActor: ActorBot externalUser: ExternalUser
    onBehalfOf: User reactions: [Reaction!]! issue: Issue
  }
  type CommentConnection { nodes: [Comment!]! pageInfo: PageInfo! }
  type Issue { team: Team! id: ID! createdAt: String! identifier: String! title: String! description: String state: WorkflowState! needs(first: Int, after: String): CustomerNeedConnection! }
  type Project { id: ID! name: String! status: ProjectStatus! needs(first: Int, after: String): CustomerNeedConnection! }
  type Customer { id: ID! name: String! }
  type CustomerNeed { id: ID! priority: Float! body: String issue: Issue originalIssue: Issue project: Project }
  type TeamConnection { nodes: [Team!]! pageInfo: PageInfo! }
  type LabelConnection { nodes: [Label!]! pageInfo: PageInfo! }
  type IssueConnection { nodes: [Issue!]! pageInfo: PageInfo! }
  type ProjectConnection { nodes: [Project!]! pageInfo: PageInfo! }
  type CustomerConnection { nodes: [Customer!]! pageInfo: PageInfo! }
  type CustomerNeedConnection { nodes: [CustomerNeed!]! pageInfo: PageInfo! }

  type Query {
    viewer: User!
    teams(first: Int, filter: TeamFilter): TeamConnection!
    issueLabels(first: Int, filter: IssueLabelFilter): LabelConnection!
    projectLabels(first: Int, filter: ProjectLabelFilter): LabelConnection!
    issues(first: Int, after: String, filter: IssueFilter, includeArchived: Boolean): IssueConnection!
    issue(id: String!): Issue!
    projects(first: Int, after: String, filter: ProjectFilter): ProjectConnection!
    project(id: String!): Project!
    customers(first: Int, filter: CustomerFilter): CustomerConnection!
    customerNeeds(first: Int, after: String, filter: CustomerNeedFilter, includeArchived: Boolean): CustomerNeedConnection!
    comments(first: Int, after: String, filter: CommentFilter, includeArchived: Boolean): CommentConnection!
  }

  input IssueCreateInput { id: String teamId: String! title: String description: String stateId: String labelIds: [String!] }
  input CustomerNeedCreateInput { id: String issueId: String projectId: String customerId: String body: String priority: Float createAsUser: String }
  input CustomerNeedUpdateInput { body: String priority: Float }
  input CustomerUpsertInput { externalId: String name: String }
  input CustomerUpdateInput { name: String }
  input IssueLabelCreateInput { name: String! }
  input ProjectLabelCreateInput { name: String! }
  input CommentCreateInput { id: String issueId: String parentId: String body: String doNotSubscribeToIssue: Boolean }
  input CommentUpdateInput { body: String }
  input ReactionCreateInput { id: String commentId: String emoji: String! }
  type CommentPayload { success: Boolean! }
  type IssuePayload { success: Boolean! issue: Issue }
  type CustomerNeedPayload { success: Boolean! need: CustomerNeed! }
  type CustomerPayload { success: Boolean! customer: Customer! }
  type LabelPayload { success: Boolean! issueLabel: Label! }
  type ProjectLabelPayload { success: Boolean! }
  type DeletePayload { success: Boolean! }
  type UploadFileHeader { key: String! value: String! }
  type UploadFile { uploadUrl: String! assetUrl: String! headers: [UploadFileHeader!]! }
  type UploadPayload { success: Boolean! uploadFile: UploadFile }

  type Mutation {
    commentCreate(input: CommentCreateInput!): CommentPayload!
    commentUpdate(id: String!, input: CommentUpdateInput!): CommentPayload!
    commentDelete(id: String!): DeletePayload!
    reactionCreate(input: ReactionCreateInput!): CommentPayload!
    issueCreate(input: IssueCreateInput!): IssuePayload!
    issueLabelCreate(input: IssueLabelCreateInput!): LabelPayload!
    projectLabelCreate(input: ProjectLabelCreateInput!): ProjectLabelPayload!
    customerUpsert(input: CustomerUpsertInput!): CustomerPayload!
    customerUpdate(id: String!, input: CustomerUpdateInput!): CustomerPayload!
    customerNeedCreate(input: CustomerNeedCreateInput!): CustomerNeedPayload!
    customerNeedUpdate(id: String!, input: CustomerNeedUpdateInput!): CustomerNeedPayload!
    customerNeedDelete(id: String!): DeletePayload!
    fileUpload(contentType: String!, filename: String!, size: Int!): UploadPayload!
  }
`);

export const MAX_COMPLEXITY = 10_000;

/** Linear's scoring: properties 0.1, objects 1, connections multiplied by their page size. */
export function complexity(query: string, variables: Record<string, unknown> = {}) {
  const document = parse(query);
  const info = new TypeInfo(schema);
  const stack: { own: number; children: number; pageSize: number | null }[] = [{ own: 0, children: 0, pageSize: null }];
  visit(
    document,
    visitWithTypeInfo(info, {
      [Kind.FIELD]: {
        enter(node) {
          const type = getNamedType(info.getType()!);
          let pageSize: number | null = null;
          if (type.name.endsWith("Connection")) {
            const first = node.arguments?.find((argument) => argument.name.value === "first")?.value;
            pageSize = first?.kind === Kind.INT ? Number(first.value) : first?.kind === Kind.VARIABLE ? Number(variables[first.name.value] ?? 50) : 50;
          }
          stack.push({ own: node.selectionSet ? 1 : 0.1, children: 0, pageSize });
          if (!node.selectionSet) {
            const leaf = stack.pop()!;
            stack.at(-1)!.children += leaf.own;
          }
        },
        leave(node) {
          if (!node.selectionSet) return;
          const field = stack.pop()!;
          stack.at(-1)!.children += field.pageSize === null ? field.own + field.children : field.pageSize * field.children;
        },
      },
    }),
  );
  return Math.ceil(stack[0].children);
}

type Filter = Record<string, unknown>;

function matches(value: any, filter: Filter | null | undefined): boolean {
  return Object.entries(filter ?? {}).every(([key, expected]) => {
    if (expected === undefined) return true;
    if (key === "eq") return value === expected;
    if (key === "in") return (expected as unknown[]).includes(value);
    if (key === "startsWith") return typeof value === "string" && value.startsWith(expected as string);
    if (key === "startsWithIgnoreCase") return typeof value === "string" && value.toLowerCase().startsWith((expected as string).toLowerCase());
    if (key === "or") return (expected as Filter[]).some((entry) => matches(value, entry));
    if (key === "null") return (value == null) === expected;
    if (key === "some") return (value as unknown[]).some((entry) => matches(entry, expected as Filter));
    const field = value?.[key];
    if (Array.isArray(field) && !("some" in (expected as Filter))) {
      return field.some((entry) => matches(entry, expected as Filter));
    }
    return matches(field, expected as Filter);
  });
}

function page<T>(all: T[], { first, after }: { first?: number | null; after?: string | null }) {
  const size = first ?? 50;
  if (size > 250) throw new GraphQLError("first must be 250 or less", { extensions: { code: "INVALID_INPUT" } });
  const start = after ? Number(after) : 0;
  const nodes = all.slice(start, start + size);
  const end = start + nodes.length;
  return { nodes, pageInfo: { hasNextPage: end < all.length, endCursor: nodes.length ? String(end) : null } };
}

export interface MockIssue {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  teamId: string;
  stateType: string;
  labels: string[];
  projectId?: string | null;
  archived?: boolean;
  createdAt: string;
}
export interface MockProject {
  id: string;
  name: string;
  statusType: string;
  labels: string[];
  teamIds: string[];
}
export interface MockNeed {
  id: string;
  issueId: string | null;
  projectId: string | null;
  customerId: string | null;
  body: string | null;
  priority: number;
  createAsUser?: string | null;
  originalIssueId?: string | null;
}

export interface MockUser {
  id: string;
  name: string;
  app: boolean;
  active: boolean;
  guest: boolean;
}
export interface MockComment {
  id: string;
  issueId: string;
  parentId: string | null;
  body: string;
  userId: string | null;
  createdAt: string;
  editedAt?: string | null;
  botActor?: { id: string } | null;
  externalUser?: { id: string } | null;
  reactions: { id: string; emoji: string; userId: string; createdAt?: string }[];
}

/** The portal's own app account is the viewer: everything it writes is by this user. */
export const APP_USER = "user-portal-app";
export const OWNER = "user-owner";

/** A small picture to attach, standing for a screenshot. */
const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAACBUlEQVR42u3bsQ2AMAxFwUyXNjO6zVyO2IGKmo4qwnCnP4GlV7plHmZWdM0JzARsZgI2MwGbCdjMBGxmAjYzAZsJ2MwEbGYCNhOwmQnYzARsZgI2E7CZCdjMBGxmAjYTsJkJ2MwEbCZgMxOwmQnYzARsJmAze2HAJ1CWgEHAgIABAYOAAQEDAgYEDAIGBAwIGAQMCBgQMCBgEDAgYEDAgIBBwICAAQGDgIF/Bjz6MrOHE7CZgAVsJmABmwnYTMACNhOwgM0EbGYCNhOwgM0ELGAzAZsJWMBmAhawmYDNTMBmAhawmYAFbCZgMxOwmYAFbCZgAZsJ2EzAAjYTMFCLgEHAgIABAYOAAQEDAgYEDAIGBAwIGAQMCBgQMCBgEDAgYEDAgIBBwHcR02zbpCtgE7CABWwCFrCZgAVsAhawgE3AAjYTsIDNBCxgE7CABWwCFrCZgAVsAhawE4CAAQEDAgYBAwIGBAwIGAQMCBgQMAgYEDAgYGBvwB7czLuigM0ELGAzAQvYBCxgMwEL2EzAAjYTsIBNwAI2E7CAzQQsYDMBmwnYMwMgYBAwIGBAwICAQcCAgAEBg4ABAQMCBgQMAgYEDAgYEDAIGBAwIGAQMCBgQMCAgEHAgIABAYOAAQEDAgYEDAIGBAwIGBAwCBgQMCBgEDAgYEDAgIBBwICAAQEDAoYPuAB7X3uxlWLhYgAAAABJRU5ErkJggg==",
  "base64",
);

const STATES = ["triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"];

export class MockLinear {
  teams = [
    { id: "team-other", key: "OTH", triageEnabled: false },
    { id: "team-mem", key: "MEM", triageEnabled: true },
  ];
  issueLabels: { id: string; name: string }[] = [];
  projectLabels: { id: string; name: string }[] = [];
  issues: MockIssue[] = [];
  projects: MockProject[] = [];
  customers: { id: string; name: string; externalIds: string[] }[] = [];
  needs: MockNeed[] = [];
  comments: MockComment[] = [];
  users: MockUser[] = [
    { id: APP_USER, name: "Feedback", app: true, active: true, guest: false },
    { id: OWNER, name: "Alex Morgan", app: false, active: true, guest: false },
    { id: "user-guest", name: "Gale Guest", app: false, active: true, guest: true },
    { id: "user-other-app", name: "Other App", app: true, active: true, guest: false },
  ];
  uploads = new Map<string, { type: string; size: number; bytes?: Uint8Array }>();
  operations: { name: string; complexity: number; variables: any }[] = [];
  /** Operation or "PUT upload" names that fail, with how many more times. */
  failures = new Map<string, number>();
  rateLimited = false;
  /** Lets a test hold an upload open, or see that it has begun. */
  onUpload: (() => Promise<void> | void) | null = null;
  private number = 0;
  /** Files that answer with a redirect instead, by path. */
  redirects = new Map<string, string>();
  /** Whether the file host answers Range requests itself. */
  servesRanges = false;
  /** Every file request, to see where the token went. */
  downloads: { url: string; authorized: boolean }[] = [];

  constructor(private origin = "https://uploads.linear.test") {}

  addIssue(fields: Partial<MockIssue> & { title: string }) {
    const issue: MockIssue = {
      id: randomUUID(),
      identifier: `MEM-${++this.number}`,
      description: null,
      teamId: "team-mem",
      stateType: "backlog",
      labels: [],
      createdAt: new Date().toISOString(),
      ...fields,
    };
    this.issues.push(issue);
    return issue;
  }

  addNeed(fields: Partial<MockNeed>) {
    const need: MockNeed = { id: randomUUID(), issueId: null, projectId: null, customerId: null, body: null, priority: 0, ...fields };
    this.needs.push(need);
    return need;
  }

  /**
   * As Linear documents it: the duplicate is closed and its requests move to the
   * other issue. Whether a second move keeps the first original is not said, so
   * the mock assumes the worse and overwrites it.
   */
  markDuplicate(issueId: string, canonicalId: string) {
    this.find(this.issues, issueId, "Issue").stateType = "duplicate";
    this.find(this.issues, canonicalId, "Issue");
    for (const need of this.needs.filter((candidate) => candidate.issueId === issueId)) {
      Object.assign(need, { issueId: canonicalId, originalIssueId: issueId });
    }
  }

  addComment(fields: Partial<MockComment> & { issueId: string; body: string }) {
    const comment: MockComment = {
      id: randomUUID(),
      parentId: null,
      userId: OWNER,
      createdAt: new Date().toISOString(),
      reactions: [],
      ...fields,
    };
    this.comments.push(comment);
    return comment;
  }

  /** The reply threads on an issue, oldest first. The app comments there for other reasons too. */
  threadsOf(issueId?: string) {
    return this.comments.filter(
      (comment) => comment.issueId === issueId && !comment.parentId && comment.userId === APP_USER && comment.body.startsWith("Reply in this thread to "),
    );
  }

  editComment(id: string, body: string) {
    Object.assign(this.find(this.comments, id, "Comment"), { body, editedAt: new Date().toISOString() });
  }

  deleteComment(id: string) {
    this.find(this.comments, id, "Comment");
    this.retired.add(id);
    this.comments = this.comments.filter((comment) => comment.id !== id && comment.parentId !== id);
  }

  /** The request Linear sends for a new comment, signed like Linear signs it. */
  webhook(comment: MockComment, secret: string, { action = "create", timestamp = Date.now() } = {}) {
    const body = JSON.stringify({
      action,
      type: "Comment",
      createdAt: new Date(timestamp).toISOString(),
      webhookTimestamp: timestamp,
      data: {
        id: comment.id,
        body: comment.body,
        issueId: comment.issueId,
        parentId: comment.parentId,
        userId: comment.userId,
      },
    });
    const signature = createHmac("sha256", secret).update(body).digest("hex");
    return { body, headers: { "Content-Type": "application/json", "Linear-Signature": signature, "Linear-Event": "Comment" } };
  }

  private user = (id: string | null) => this.users.find((user) => user.id === id) ?? null;

  /** Assumed of Linear: a deleted comment's or request's id cannot be used again. */
  private retired = new Set<string>();

  private commentNode = (comment: MockComment): any => {
    const parent = this.comments.find((candidate) => candidate.id === comment.parentId);
    const issue = this.issues.find((candidate) => candidate.id === comment.issueId);
    return {
      ...comment,
      parent: parent ? this.commentNode(parent) : null,
      user: this.user(comment.userId),
      botActor: comment.botActor ?? null,
      externalUser: comment.externalUser ?? null,
      onBehalfOf: null,
      reactions: comment.reactions.map((reaction) => ({ ...reaction, user: this.user(reaction.userId) })),
      issue: issue ? this.issueNode(issue) : null,
    };
  };

  /** A file someone attached in Linear: private, and fetched with a token. */
  addFile(name: string, type: string, bytes: Uint8Array) {
    const token = randomUUID();
    this.uploads.set(token, { type, size: bytes.length, bytes });
    return `https://uploads.linear.app/mock/${token}/${encodeURIComponent(name)}`;
  }

  fail(operation: string, times = 1) {
    this.failures.set(operation, times);
  }

  private consumeFailure(operation: string) {
    const left = this.failures.get(operation) ?? 0;
    if (!left) return false;
    this.failures.set(operation, left - 1);
    return true;
  }

  private team(id: string) {
    const team = this.teams.find((candidate) => candidate.id === id);
    if (!team) throw new GraphQLError("Entity not found: Team", { extensions: { code: "INVALID_INPUT" } });
    return {
      ...team,
      triageIssueState: { id: `${id}:triage`, type: "triage" },
      defaultIssueState: { id: `${id}:backlog`, type: "backlog" },
    };
  }

  private needNode = (need: MockNeed) => {
    const issue = this.issues.find((candidate) => candidate.id === need.issueId);
    const project = this.projects.find((candidate) => candidate.id === (need.projectId ?? issue?.projectId));
    return {
      ...need,
      issue: issue ? this.issueNode(issue) : null,
      originalIssue: this.issues
        .filter((candidate) => candidate.id === need.originalIssueId)
        .map(this.issueNode)[0] ?? null,
      project: project ? this.projectNode(project) : null,
      customer: need.customerId ? { id: need.customerId } : null,
    };
  };

  private issueNode = (issue: MockIssue) => ({
    ...issue,
    state: { id: `${issue.teamId}:${issue.stateType}`, type: issue.stateType },
    team: this.teams.find((team) => team.id === issue.teamId),
    labels: issue.labels.map((name) => ({ name })),
    needs: (args: object) => page(this.needs.filter((need) => need.issueId === issue.id).map(this.needNode), args),
  });

  private projectNode = (project: MockProject) => ({
    ...project,
    status: { type: project.statusType },
    labels: project.labels.map((name) => ({ name })),
    accessibleTeams: this.teams.filter((team) => project.teamIds.includes(team.id)),
    needs: (args: object) =>
      page(
        this.needs
          .filter((need) => need.projectId === project.id || this.issues.some((issue) => issue.id === need.issueId && issue.projectId === project.id))
          .map(this.needNode),
        args,
      ),
  });

  private find<T extends { id: string }>(list: T[], id: string, kind: string): T {
    const found = list.find((entry) => entry.id === id);
    if (!found) throw new GraphQLError(`Entity not found: ${kind}`, { extensions: { code: "INVALID_INPUT" } });
    return found;
  }

  private unused(list: { id: string }[], id: string | undefined) {
    if (id && list.some((entry) => entry.id === id)) {
      throw new GraphQLError("Entity with this id already exists", { extensions: { code: "INVALID_INPUT" } });
    }
  }

  private root = {
    teams: (args: any) => page(this.teams.map((team) => this.team(team.id)).filter((team) => matches(team, args.filter)), args),
    issueLabels: (args: any) => page(this.issueLabels.filter((label) => matches(label, args.filter)), args),
    projectLabels: (args: any) => page(this.projectLabels.filter((label) => matches(label, args.filter)), args),
    issues: (args: any) =>
      page(
        this.issues
          .filter((issue) => args.includeArchived || !issue.archived)
          .map(this.issueNode)
          .filter((issue) => matches(issue, args.filter)),
        args,
      ),
    issue: ({ id }: { id: string }) => this.issueNode(this.find(this.issues, id, "Issue")),
    projects: (args: any) => page(this.projects.map(this.projectNode).filter((project) => matches(project, args.filter)), args),
    project: ({ id }: { id: string }) => this.projectNode(this.find(this.projects, id, "Project")),
    customers: (args: any) => page(this.customers.filter((customer) => matches(customer, args.filter)), args),
    viewer: () => this.user(APP_USER),
    comments: (args: any) => page(this.comments.map(this.commentNode).filter((comment) => matches(comment, args.filter)), args),
    commentCreate: ({ input }: any) => {
      this.unused([...this.comments, ...[...this.retired].map((id) => ({ id }))], input.id);
      this.find(this.issues, input.issueId, "Issue");
      if (input.parentId) this.find(this.comments, input.parentId, "Comment");
      this.addComment({
        id: input.id ?? randomUUID(),
        issueId: input.issueId,
        parentId: input.parentId ?? null,
        body: input.body,
        userId: APP_USER,
      });
      return { success: true };
    },
    commentUpdate: ({ id, input }: any) => {
      this.editComment(id, input.body);
      return { success: true };
    },
    commentDelete: ({ id }: any) => {
      this.deleteComment(id);
      return { success: true };
    },
    reactionCreate: ({ input }: any) => {
      const comment = this.find(this.comments, input.commentId, "Comment");
      if (!comment.reactions.some((reaction) => reaction.emoji === input.emoji && reaction.userId === APP_USER)) {
        comment.reactions.push({ id: input.id ?? randomUUID(), emoji: input.emoji, userId: APP_USER, createdAt: new Date().toISOString() });
      }
      return { success: true };
    },
    customerNeeds: (args: any) => page(this.needs.map(this.needNode).filter((need) => matches(need, args.filter)), args),

    issueCreate: ({ input }: any) => {
      this.unused(this.issues, input.id);
      this.team(input.teamId);
      const stateType = input.stateId?.split(":")[1] ?? "backlog";
      if (!STATES.includes(stateType)) throw new GraphQLError("Unknown state");
      const issue = this.addIssue({
        id: input.id ?? randomUUID(),
        teamId: input.teamId,
        title: input.title,
        description: input.description ?? null,
        stateType,
        labels: (input.labelIds ?? []).map((id: string) => this.find(this.issueLabels, id, "Label").name),
      });
      return { success: true, issue: this.issueNode(issue) };
    },
    issueLabelCreate: ({ input }: any) => {
      const label = { id: randomUUID(), name: input.name };
      this.issueLabels.push(label);
      return { success: true, issueLabel: label };
    },
    projectLabelCreate: ({ input }: any) => {
      this.projectLabels.push({ id: randomUUID(), name: input.name });
      return { success: true };
    },
    customerUpsert: ({ input }: any) => {
      let customer = this.customers.find((entry) => entry.externalIds.includes(input.externalId));
      if (!customer) {
        customer = { id: randomUUID(), name: input.name, externalIds: [input.externalId] };
        this.customers.push(customer);
      }
      return { success: true, customer };
    },
    customerUpdate: ({ id, input }: any) => {
      const customer = this.find(this.customers, id, "Customer");
      Object.assign(customer, input);
      return { success: true, customer };
    },
    customerNeedCreate: ({ input }: any) => {
      this.unused([...this.needs, ...[...this.retired].map((id) => ({ id }))], input.id);
      if (!input.issueId && !input.projectId) throw new GraphQLError("Either issueId or projectId must be provided");
      if (input.issueId) this.find(this.issues, input.issueId, "Issue");
      const need = this.addNeed({ ...input, id: input.id ?? randomUUID() });
      return { success: true, need: this.needNode(need) };
    },
    customerNeedUpdate: ({ id, input }: any) => {
      const need = this.find(this.needs, id, "CustomerNeed");
      Object.assign(need, input);
      return { success: true, need: this.needNode(need) };
    },
    customerNeedDelete: ({ id }: any) => {
      this.find(this.needs, id, "CustomerNeed");
      this.retired.add(id);
      this.needs = this.needs.filter((need) => need.id !== id);
      return { success: true };
    },
    fileUpload: ({ contentType, filename, size }: any) => {
      const token = randomUUID();
      this.uploads.set(token, { type: contentType, size });
      return {
        success: true,
        uploadFile: {
          uploadUrl: `${this.origin}/mock-upload/${token}`,
          assetUrl: `https://uploads.linear.app/mock/${token}/${encodeURIComponent(filename)}`,
          headers: [{ key: "x-mock-signature", value: token }],
        },
      };
    },
  };

  async execute(query: string, variables: Record<string, unknown> = {}) {
    const name = getOperationAST(parse(query))?.name?.value ?? "anonymous";
    const cost = complexity(query, variables);
    this.operations.push({ name, complexity: cost, variables });
    if (cost > MAX_COMPLEXITY) {
      return { status: 400, body: { errors: [{ message: `Query too complex: ${cost}`, extensions: { code: "INPUT_ERROR" } }] } };
    }
    if (this.rateLimited) {
      return { status: 429, body: { errors: [{ message: "Rate limit exceeded", extensions: { code: "RATELIMITED" } }] } };
    }
    if (this.consumeFailure(name)) {
      return { status: 500, body: { errors: [{ message: "Mock failure", extensions: { code: "INTERNAL_SERVER_ERROR" } }] } };
    }
    const result = await graphql({ schema, source: query, rootValue: this.root, variableValues: variables });
    return { status: 200, body: JSON.parse(JSON.stringify(result)) };
  }

  /** One entry point for both the HTTP server and Miniflare's outbound requests. */
  async handle(request: { url: string; method: string; headers: { get(name: string): string | null }; arrayBuffer(): Promise<ArrayBuffer> }) {
    const url = new URL(request.url);
    const json = (status: number, body: unknown): { status: number; body: string | Buffer; headers: Record<string, string> } =>
      ({ status, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/graphql") {
      if (!request.headers.get("Authorization")?.startsWith("Bearer ")) return json(401, { errors: [{ message: "Unauthenticated" }] });
      const { query, variables } = JSON.parse(Buffer.from(await request.arrayBuffer()).toString("utf8"));
      const { status, body } = await this.execute(query, variables);
      return json(status, body);
    }
    if (url.pathname === "/oauth/token") {
      return json(200, { access_token: "mock-access", refresh_token: "mock-refresh", expires_in: 86_400 });
    }
    const file = /^\/mock\/([0-9a-f-]{36})\//.exec(url.pathname);
    if (file && request.method === "GET") {
      const authorized = !!request.headers.get("Authorization")?.startsWith("Bearer ");
      this.downloads.push({ url: url.href, authorized });
      const location = this.redirects.get(url.pathname);
      if (location) return { status: 302, body: "", headers: { Location: location } };
      const upload = this.uploads.get(file[1]);
      if (!authorized || !upload?.bytes) return json(authorized ? 404 : 401, { error: "Not available" });
      const bytes = Buffer.from(upload.bytes);
      const range = this.servesRanges ? /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("Range") ?? "") : null;
      if (range) {
        const [start, end] = [Number(range[1]), Math.min(Number(range[2]), bytes.length - 1)];
        const headers = {
          "Content-Type": upload.type,
          "Content-Length": String(end - start + 1),
          "Content-Range": `bytes ${start}-${end}/${bytes.length}`,
        };
        return { status: 206, body: bytes.subarray(start, end + 1), headers };
      }
      return { status: 200, body: bytes, headers: { "Content-Type": upload.type, "Content-Length": String(bytes.length) } };
    }
    if (url.pathname.startsWith("/mock-upload/") && request.method === "PUT") {
      const token = url.pathname.split("/").at(-1)!;
      const upload = this.uploads.get(token);
      await this.onUpload?.();
      const bytes = new Uint8Array(await request.arrayBuffer());
      const signed =
        upload &&
        request.headers.get("x-mock-signature") === token &&
        request.headers.get("Content-Type") === upload.type &&
        request.headers.get("Cache-Control") === "public, max-age=31536000" &&
        bytes.length === upload.size;
      if (this.consumeFailure("PUT upload") || !signed) return { status: 403, body: "Forbidden", headers: {} };
      upload.bytes = bytes;
      return { status: 200, body: "", headers: {} };
    }
    return json(404, { error: "Not found" });
  }
}

/** Serves the mock over HTTP, with a few extra routes for trying the portal by hand. */
export function serveMockLinear(
  mock: MockLinear,
  port: number,
  publicLabel: string,
  portal?: { origin: string; webhookSecret: string; answerAddress: string },
) {
  // Emails the portal would have sent. Nothing leaves this machine.
  const mail: { to: string; replyTo?: string; subject: string; text: string; html?: string; headers?: Record<string, string>; attachments?: { content: string; type: string; contentId?: string }[] }[] = [];
  const server = createServer(async (incoming, outgoing) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const url = new URL(incoming.url ?? "/", `http://localhost:${port}`);
      let response: { status: number; body: string | Buffer; headers: Record<string, string> };
      const reply = (value: unknown) => ({ status: 200, body: JSON.stringify(value, null, 2), headers: { "Content-Type": "application/json" } });
      if (url.pathname === "/mock/state") {
        const uploads = [...mock.uploads.values()].map(({ type, size, bytes }) => ({ type, size, received: bytes?.length ?? 0 }));
        response = reply({ issues: mock.issues, needs: mock.needs, customers: mock.customers, comments: mock.comments, uploads });
      } else if (url.pathname === "/mock/mail") {
        if (incoming.method === "POST") mail.push(JSON.parse(body.toString("utf8")));
        response = reply(mail);
      } else if (url.pathname === "/mock/mail/latest" && mail.some((message) => message.html)) {
        const latest = mail.findLast((message) => message.html)!;
        // A browser cannot follow cid: links, so the pictures are put in place.
        const page = (latest.attachments ?? []).reduce(
          (html, file) => (file.contentId ? html.replace(`cid:${file.contentId}`, `data:${file.type};base64,${file.content}`) : html),
          latest.html!,
        );
        response = { status: 200, body: page, headers: { "Content-Type": "text/html; charset=utf-8" } };
      } else if (url.pathname === "/mock/reply" && incoming.method === "POST" && portal) {
        // A comment from the owner, in the newest thread of the issue unless one is named.
        const wanted = url.searchParams.get("issue");
        const issue = mock.issues.find((entry) => entry.identifier === wanted || entry.id === wanted);
        const roots = mock.threadsOf(issue?.id);
        const thread = url.searchParams.has("thread") ? roots.find((comment) => comment.id === url.searchParams.get("thread")) : roots.at(-1);
        if (!issue || !thread || !body.length) {
          response = { status: 404, body: "Name an issue that has a thread, and send the comment as the body.", headers: {} };
        } else {
          const picture = url.searchParams.has("image") ? `\n\n![screenshot.png](${mock.addFile("screenshot.png", "image/png", SAMPLE_PNG)})` : "";
          const comment = mock.addComment({ issueId: issue.id, parentId: thread.id, body: body.toString("utf8") + picture });
          const delivery = mock.webhook(comment, portal.webhookSecret);
          const delivered = await fetch(`${portal.origin}/api/linear/webhook`, { method: "POST", ...delivery });
          response = reply({ comment, webhook: delivered.status });
        }
      } else if (url.pathname === "/mock/answer" && incoming.method === "POST" && portal) {
        // The person's email back, answering the latest email of the issue's newest thread.
        const wanted = url.searchParams.get("issue");
        const issue = mock.issues.find((entry) => entry.identifier === wanted || entry.id === wanted);
        const thread = mock.threadsOf(issue?.id).at(-1);
        const from = url.searchParams.get("from") ?? "sam@example.com";
        const sent = mail.findLast((message) => message.headers?.References?.includes(`<thread.${thread?.id.replaceAll("-", "")}.`));
        if (!sent || !body.length) {
          response = { status: 404, body: "Name an issue whose thread has been emailed, and send their answer as the body.", headers: {} };
        } else {
          const to = sent.replyTo!;
          const sentAs = `<${randomUUID()}@send.example>`;
          const photo = url.searchParams.has("photo")
            ? ["--part", 'Content-Type: image/png; name="photo.png"', 'Content-Disposition: attachment; filename="photo.png"', "Content-Transfer-Encoding: base64", "", SAMPLE_PNG.toString("base64")]
            : [];
          const raw = [
            `From: ${from}`, `To: ${to}`, "Subject: Re: your message", `Message-ID: <${randomUUID()}@mail.example>`,
            `In-Reply-To: ${sentAs}`, `References: ${sent.headers!.References} ${sentAs}`,
            "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="part"', "",
            "--part", "Content-Type: text/plain; charset=utf-8", "", body.toString("utf8"), ...photo, "--part--",
          ].join("\r\n");
          const delivered = await fetch(`${portal.origin}/api/email/local?${new URLSearchParams({ from, to })}`, {
            method: "POST",
            headers: { "Content-Type": "message/rfc822" },
            body: raw,
          });
          response = reply({ to, portal: delivered.status, ...(await delivered.json().catch(() => ({}))) });
        }
      } else if (url.pathname === "/mock/new" && incoming.method === "POST" && portal) {
        // Someone's first email to the support address, as Cloudflare would hand it over.
        const from = url.searchParams.get("from") ?? "ana@example.com";
        const to = portal.answerAddress;
        const raw = [
          "Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass",
          `From: ${from}`, `To: ${to}`, `Subject: ${url.searchParams.get("subject") ?? "Help"}`, `Message-ID: <${randomUUID()}@mail.example>`,
          "Content-Type: text/plain; charset=utf-8", "", body.toString("utf8"),
        ].join("\r\n");
        const delivered = await fetch(`${portal.origin}/api/email/local?${new URLSearchParams({ from, to })}`, {
          method: "POST",
          headers: { "Content-Type": "message/rfc822" },
          body: raw,
        });
        response = reply({ to, portal: delivered.status, ...(await delivered.json().catch(() => ({}))) });
      } else if (url.pathname === "/mock/publish" && incoming.method === "POST") {
        const wanted = url.searchParams.get("issue");
        const issue = mock.issues.find((entry) => entry.identifier === wanted || entry.id === wanted);
        if (!issue) response = { status: 404, body: "No such issue", headers: {} };
        else {
          if (!issue.labels.includes(publicLabel)) issue.labels.push(publicLabel);
          issue.stateType = url.searchParams.get("state") ?? (issue.stateType === "triage" ? "backlog" : issue.stateType);
          response = reply(issue);
        }
      } else {
        response = await mock.handle({
          url: url.href,
          method: incoming.method ?? "GET",
          headers: { get: (name) => (incoming.headers[name.toLowerCase()] as string | undefined) ?? null },
          arrayBuffer: async () => new Uint8Array(body).buffer,
        });
      }
      outgoing.writeHead(response.status, response.headers).end(response.body);
    } catch (error) {
      console.error(error);
      outgoing.writeHead(500).end();
    }
  });
  return new Promise<typeof server>((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
