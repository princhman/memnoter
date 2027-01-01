/* eslint-disable */
/** Internal type. DO NOT USE DIRECTLY. */
type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
/** Internal type. DO NOT USE DIRECTLY. */
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
import type { TypedDocumentNode as DocumentNode } from '@graphql-typed-document-node/core';
/** Activity collection filtering options. */
export type ActivityCollectionFilter = {
  /** Compound filters, all of which need to be matched by the activity. */
  and?: Array<ActivityCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that needs to be matched by all activities. */
  every?: ActivityFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the collection length. */
  length?: NumberComparator | null | undefined;
  /** Compound filters, one of which need to be matched by the activity. */
  or?: Array<ActivityCollectionFilter> | null | undefined;
  /** Filters that needs to be matched by some activities. */
  some?: ActivityFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Filters that the activity's user must satisfy. */
  user?: UserFilter | null | undefined;
};

/** Activity filtering options. */
export type ActivityFilter = {
  /** Compound filters, all of which need to be matched by the activity. */
  and?: Array<ActivityFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Compound filters, one of which need to be matched by the activity. */
  or?: Array<ActivityFilter> | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Filters that the activity's user must satisfy. */
  user?: UserFilter | null | undefined;
};

/** Conditions on a collection of attachments. Use some to require a matching item, every to check the whole collection, or length to check its size. Direct attachment fields act as some only when no and, or, some, every, or length clause is supplied. */
export type AttachmentCollectionFilter = {
  /** Collection conditions that must all match. Different some branches can be satisfied by different attachments. */
  and?: Array<AttachmentCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the user who added the attachment. Use null: true when no user is recorded. */
  creator?: NullableUserFilter | null | undefined;
  /** Requires at least one related attachment and requires every related attachment to match these conditions. Use length: { eq: 0 } to find an empty collection. */
  every?: AttachmentFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Conditions on the total number of related attachments, independent of some or every. Use eq: 0 to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Alternative collection conditions; at least one must match. Other collection clauses at this level still apply. An empty list adds no condition. */
  or?: Array<AttachmentCollectionFilter> | null | undefined;
  /** Requires at least one related attachment to match these conditions. An empty collection does not match. */
  some?: AttachmentFilter | null | undefined;
  /** Conditions on the integration or application that created the attachment, such as github or slack. This uses recorded source metadata rather than inferring a service from the URL. */
  sourceType?: SourceTypeComparator | null | undefined;
  /** Conditions on the attachment’s secondary display text. Use null: true for attachments without a subtitle. */
  subtitle?: NullableStringComparator | null | undefined;
  /** Conditions on the attachment’s display title, independent of the title at the linked URL. */
  title?: StringComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Conditions on the external URL attached to the issue. An exact URL comparison matches the stored value. */
  url?: StringComparator | null | undefined;
};

/** Conditions used to select attachments. Supplied fields are combined with AND; use `or` to accept alternatives and `and` to group conditions. */
export type AttachmentFilter = {
  /** Conditions that the attachment must all match. These are combined with the other fields in this filter. */
  and?: Array<AttachmentFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the user who added the attachment. Use null: true when no user is recorded. */
  creator?: NullableUserFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Alternative conditions; the attachment must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<AttachmentFilter> | null | undefined;
  /** Conditions on the integration or application that created the attachment, such as github or slack. This uses recorded source metadata rather than inferring a service from the URL. */
  sourceType?: SourceTypeComparator | null | undefined;
  /** Conditions on the attachment’s secondary display text. Use null: true for attachments without a subtitle. */
  subtitle?: NullableStringComparator | null | undefined;
  /** Conditions on the attachment’s display title, independent of the title at the linked URL. */
  title?: StringComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Conditions on the external URL attached to the issue. An exact URL comparison matches the stored value. */
  url?: StringComparator | null | undefined;
};

/** Filters a boolean field. Use `{ eq: true }` to require it to be enabled, or `{ eq: false }` to require it to be disabled. A missing value does not match either condition. */
export type BooleanComparator = {
  /** Matches this boolean value. */
  eq?: boolean | null | undefined;
  /** Matches the opposite boolean value. */
  neq?: boolean | null | undefined;
};

/** Conditions on a collection of comments. Use some to require a matching item, every to check the whole collection, or length to check its size. Direct comment fields act as some only when no and, or, some, every, or length clause is supplied. */
export type CommentCollectionFilter = {
  /** Collection conditions that must all match. Different some branches can be satisfied by different comments. */
  and?: Array<CommentCollectionFilter> | null | undefined;
  /** Conditions on the stored comment body text. This filters the comment itself, not its quoted text or replies. */
  body?: StringComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the rich-text content being discussed, such as a document body or issue description. Use its issue or document filter to choose the enclosing resource. */
  documentContent?: NullableDocumentContentFilter | null | undefined;
  /** Requires at least one related comment and requires every related comment to match these conditions. Use length: { eq: 0 } to find an empty collection. */
  every?: CommentFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Filters that the comment's initiative must satisfy. */
  initiative?: NullableInitiativeFilter | null | undefined;
  /** Conditions on the initiative update being discussed. Use null: false to select comments on initiative updates. */
  initiativeUpdate?: NullableInitiativeUpdateFilter | null | undefined;
  /** Conditions on the issue directly associated with the comment. Use documentContent to filter comments attached to an issue’s description content instead. */
  issue?: NullableIssueFilter | null | undefined;
  /** Conditions on the total number of related comments, independent of some or every. Use eq: 0 to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Conditions on customer requests linked to the comment. Use some to require a matching request or length to count linked requests. */
  needs?: CustomerNeedCollectionFilter | null | undefined;
  /** Alternative collection conditions; at least one must match. Other collection clauses at this level still apply. An empty list adds no condition. */
  or?: Array<CommentCollectionFilter> | null | undefined;
  /** Conditions on the thread’s root comment. Use null: true to return root comments, or null: false to return replies. An ID condition selects replies in one thread. */
  parent?: NullableCommentFilter | null | undefined;
  /** Filters that the comment's project must satisfy. */
  project?: NullableProjectFilter | null | undefined;
  /** Conditions on the project update being discussed. Use null: false to select comments on project updates. */
  projectUpdate?: NullableProjectUpdateFilter | null | undefined;
  /** Conditions on the comment’s emoji reactions. Use some with an emoji condition to find comments that received that reaction, or length to test the total reaction count. */
  reactions?: ReactionCollectionFilter | null | undefined;
  /** Requires at least one related comment to match these conditions. An empty collection does not match. */
  some?: CommentFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Conditions on the user recorded as the comment’s author. This does not match an app’s separate display attribution. */
  user?: UserFilter | null | undefined;
};

/** The Markdown body and destination for a new comment. Supply exactly one parent resource, such as issueId or documentContentId. To reply, also set parentId to the thread’s root comment and use the same resource as that thread. */
export type CommentCreateInput = {
  /** The comment’s message in Markdown. Required for public API creation. User mentions are processed when the comment is saved and can notify or subscribe the mentioned users. */
  body?: string | null | undefined;
  /** Display name credited with creating the comment. Available only to OAuth applications using actor=app. */
  createAsUser?: string | null | undefined;
  /** Whether to add the comment as a reply to the issue’s oldest synced Slack thread, so the reply participates in that sync. Requires an issue with an existing synced Slack thread and cannot be combined with parentId. */
  createOnSyncedSlackThread?: boolean | null | undefined;
  /** Creation time for imported comments. Must be in the past. Defaults to the current time. */
  createdAt?: unknown;
  /** Avatar URL for createAsUser. Requires createAsUser and an OAuth application using actor=app. */
  displayIconUrl?: string | null | undefined;
  /** Skip automatically subscribing the author to the issue. Defaults to false. */
  doNotSubscribeToIssue?: boolean | null | undefined;
  /** The UUID of the DocumentContent to discuss, such as a document’s content or an issue description. Supply this instead of another parent resource; it is a content ID, not the enclosing document’s UUID. A new thread on document content must highlight text, so API clients can only reply to existing threads here by also setting parentId. */
  documentContentId?: string | null | undefined;
  /** The identifier in UUID v4 format. If none is provided, the backend will generate one. */
  id?: string | null | undefined;
  /** The initiative to associate the comment with. Can be a UUID or initiative identifier (e.g., 'I-12'). */
  initiativeId?: string | null | undefined;
  /** The UUID of the initiative update to discuss. An update has one root discussion thread; use its root comment as parentId when adding a reply to an existing thread. */
  initiativeUpdateId?: string | null | undefined;
  /** The issue to associate the comment with. Can be a UUID or issue identifier (e.g., 'LIN-123'). */
  issueId?: string | null | undefined;
  /** The UUID of the thread’s root comment when creating a reply. Use the root even when replying to another reply, and supply the same parent resource as the thread. Omit this to start a thread; it cannot be combined with createOnSyncedSlackThread. Synced Intercom threads cannot receive replies through this mutation. */
  parentId?: string | null | undefined;
  /** The UUID of the post to discuss. A post has one root discussion thread; use its root comment as parentId when adding a reply. */
  postId?: string | null | undefined;
  /** The project to associate the comment with. Can be a UUID or project identifier (e.g., 'P-LIN-123'). */
  projectId?: string | null | undefined;
  /** The UUID of the project update to discuss. An update has one root discussion thread; use its root comment as parentId when adding a reply to an existing thread. */
  projectUpdateId?: string | null | undefined;
  /** The text that this comment references. Only defined for inline comments. */
  quotedText?: string | null | undefined;
};

/** Conditions used to select comments. Supplied fields are combined with AND; use `or` to accept alternatives and `and` to group conditions. */
export type CommentFilter = {
  /** Conditions that the comment must all match. These are combined with the other fields in this filter. */
  and?: Array<CommentFilter> | null | undefined;
  /** Conditions on the stored comment body text. This filters the comment itself, not its quoted text or replies. */
  body?: StringComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the rich-text content being discussed, such as a document body or issue description. Use its issue or document filter to choose the enclosing resource. */
  documentContent?: NullableDocumentContentFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Filters that the comment's initiative must satisfy. */
  initiative?: NullableInitiativeFilter | null | undefined;
  /** Conditions on the initiative update being discussed. Use null: false to select comments on initiative updates. */
  initiativeUpdate?: NullableInitiativeUpdateFilter | null | undefined;
  /** Conditions on the issue directly associated with the comment. Use documentContent to filter comments attached to an issue’s description content instead. */
  issue?: NullableIssueFilter | null | undefined;
  /** Conditions on customer requests linked to the comment. Use some to require a matching request or length to count linked requests. */
  needs?: CustomerNeedCollectionFilter | null | undefined;
  /** Alternative conditions; the comment must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<CommentFilter> | null | undefined;
  /** Conditions on the thread’s root comment. Use null: true to return root comments, or null: false to return replies. An ID condition selects replies in one thread. */
  parent?: NullableCommentFilter | null | undefined;
  /** Filters that the comment's project must satisfy. */
  project?: NullableProjectFilter | null | undefined;
  /** Conditions on the project update being discussed. Use null: false to select comments on project updates. */
  projectUpdate?: NullableProjectUpdateFilter | null | undefined;
  /** Conditions on the comment’s emoji reactions. Use some with an emoji condition to find comments that received that reaction, or length to test the total reaction count. */
  reactions?: ReactionCollectionFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Conditions on the user recorded as the comment’s author. This does not match an app’s separate display attribution. */
  user?: UserFilter | null | undefined;
};

/** The replacement Markdown body for an existing comment. Omit body to leave the content unchanged. quotedText is accepted by this input but is not currently applied by commentUpdate. */
export type CommentUpdateInput = {
  /** The replacement message in Markdown. Send an empty string to clear the body or omit it to keep the current content; null is not accepted. Content edits normally update editedAt. */
  body?: string | null | undefined;
  /** The passage associated with an inline comment. This field is accepted but is not currently changed by commentUpdate. */
  quotedText?: string | null | undefined;
};

/** [Internal] Comparator for content. */
export type ContentComparator = {
  /** [Internal] Contains constraint. */
  contains?: string | null | undefined;
  /** [Internal] Not-contains constraint. */
  notContains?: string | null | undefined;
};

/** Filters customers by name, domains, owner, customer needs, revenue, size, status, or tier. Supplied conditions must match together; use and and or to combine nested filters. */
export type CustomerFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<CustomerFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the customer's domains. */
  domains?: StringArrayComparator | null | undefined;
  /** Comparator for the customer's external IDs. */
  externalIds?: StringArrayComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the customer name. */
  name?: StringComparator | null | undefined;
  /** Filters that the customer's needs must satisfy. */
  needs?: CustomerNeedCollectionFilter | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<CustomerFilter> | null | undefined;
  /** Filters that the customer owner must satisfy. */
  owner?: NullableUserFilter | null | undefined;
  /** Comparator for the customer generated revenue. */
  revenue?: NumberComparator | null | undefined;
  /** Comparator for the customer size. */
  size?: NumberComparator | null | undefined;
  /** Comparator for the customer slack channel ID. */
  slackChannelId?: StringComparator | null | undefined;
  /** Filters that the customer's status must satisfy. */
  status?: CustomerStatusFilter | null | undefined;
  /** Filters that the customer's tier must satisfy. */
  tier?: CustomerTierFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters a related collection of customer needs. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type CustomerNeedCollectionFilter = {
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<CustomerNeedCollectionFilter> | null | undefined;
  /** Filters that the need's comment must satisfy. */
  comment?: NullableCommentFilter | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the need's customer must satisfy. */
  customer?: NullableCustomerFilter | null | undefined;
  /** Filters that needs to be matched by all customer needs. */
  every?: CustomerNeedFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Conditions on the issue linked to the need. Use { null: true } for needs without an issue. */
  issue?: NullableIssueFilter | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<CustomerNeedCollectionFilter> | null | undefined;
  /** The need’s importance: 0 for Not important or 1 for Important. */
  priority?: NumberComparator | null | undefined;
  /** Conditions on the project linked to the need. Use { null: true } for needs without a project. */
  project?: NullableProjectFilter | null | undefined;
  /** Filters that needs to be matched by some customer needs. */
  some?: CustomerNeedFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** The feedback and optional customer and work links for a new request. Requests may be created without a linked issue, project, or signal when Customer Signals is enabled. You can include Markdown feedback and a source attachment, and identify the customer by either its UUID or external-system ID. */
export type CustomerNeedCreateInput = {
  /** The UUID of an existing attachment to associate with this need as its source. */
  attachmentId?: string | null | undefined;
  /** A URL to create an attachment from and associate with this customer need as its source. */
  attachmentUrl?: string | null | undefined;
  /** The feedback in Markdown. */
  body?: string | null | undefined;
  /** The UUID of an existing comment to associate with this need for additional context. */
  commentId?: string | null | undefined;
  /** Create the need attributed to an external user with the provided name. This option is only available to OAuth applications creating needs in `actor=app` mode. */
  createAsUser?: string | null | undefined;
  /** The time at which the customer need was created (e.g. if importing from another system). Must be a time in the past. If none is provided, the backend will generate the time as now. */
  createdAt?: unknown;
  /** The external system ID of the customer this need belongs to. Cannot be used together with customerId. */
  customerExternalId?: string | null | undefined;
  /** The UUID of the customer this need belongs to. Cannot be used together with customerExternalId. */
  customerId?: string | null | undefined;
  /** Avatar URL for the external user specified in `createAsUser`. Can only be used in conjunction with `createAsUser`. This option is only available to OAuth applications creating needs in `actor=app` mode. */
  displayIconUrl?: string | null | undefined;
  /** The identifier in UUID v4 format. If none is provided, the backend will generate one. */
  id?: string | null | undefined;
  /** The optional issue UUID or identifier, such as LIN-123. */
  issueId?: string | null | undefined;
  /** Whether the customer need is important or not. 0 = Not important, 1 = Important. */
  priority?: number | null | undefined;
  projectId?: string | null | undefined;
};

/** Filters customer needs by priority or the linked customer, issue, project, or comment. Supplied conditions must match together; use and and or to combine nested filters. */
export type CustomerNeedFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<CustomerNeedFilter> | null | undefined;
  /** Filters that the need's comment must satisfy. */
  comment?: NullableCommentFilter | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the need's customer must satisfy. */
  customer?: NullableCustomerFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Conditions on the issue linked to the need. Use { null: true } for needs without an issue. */
  issue?: NullableIssueFilter | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<CustomerNeedFilter> | null | undefined;
  /** The need’s importance: 0 for Not important or 1 for Important. */
  priority?: NumberComparator | null | undefined;
  /** Conditions on the project linked to the need. Use { null: true } for needs without a project. */
  project?: NullableProjectFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Changes to an existing customer request. Omit fields to keep their current values. Moving the request to another issue also moves its source attachment, and applyPriorityToRelatedNeeds can update other requests from the same customer. */
export type CustomerNeedUpdateInput = {
  /** Whether to apply the supplied priority to other needs from the same customer on the same issue or project. This only has an effect when priority is also supplied. The mutation returns the additional changed needs in updatedRelatedNeeds. */
  applyPriorityToRelatedNeeds?: boolean | null | undefined;
  /** An HTTP or HTTPS URL to replace the request’s source attachment. Only manually added sources can be changed; omit this field for sources managed by an integration. For editable sources, null leaves the source unchanged; use clearAttachment to remove it. */
  attachmentUrl?: string | null | undefined;
  /** The replacement feedback in Markdown. Null clears the manually supplied body; source attachment content may still be returned by content. */
  body?: string | null | undefined;
  /** The external system ID of the customer to reassign this need to. Cannot be used together with customerId. */
  customerExternalId?: string | null | undefined;
  /** The UUID of the customer to reassign this need to. Cannot be used together with customerExternalId. */
  customerId?: string | null | undefined;
  /** Ignored. The mutation's id argument selects the customer need to update. */
  id?: string | null | undefined;
  /** The issue to move this need to. Accepts a UUID or issue identifier (e.g., 'LIN-123'). The need's attachment will also be moved to the target issue. */
  issueId?: string | null | undefined;
  /** Whether the customer need is important or not. 0 = Not important, 1 = Important. */
  priority?: number | null | undefined;
};

/** Filters customer statuses by name, type, display position, color, or description. Supplied conditions must match together; use and and or to combine nested filters. */
export type CustomerStatusFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<CustomerStatusFilter> | null | undefined;
  /** Comparator for the customer status color. */
  color?: StringComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the customer status description. */
  description?: StringComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the customer status name. */
  name?: StringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<CustomerStatusFilter> | null | undefined;
  /** Comparator for the customer status position. */
  position?: NumberComparator | null | undefined;
  /** Comparator for the customer status type. */
  type?: StringComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters customer tiers by display name, position, color, or description. Supplied conditions must match together; use and and or to combine nested filters. */
export type CustomerTierFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<CustomerTierFilter> | null | undefined;
  /** Comparator for the customer tier color. */
  color?: StringComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the customer tier description. */
  description?: StringComparator | null | undefined;
  /** Comparator for the customer tier display name. */
  displayName?: StringComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** True matches a missing relation; false requires a relation to be set. A direct null: true condition takes precedence over other property conditions in this filter. */
  null?: boolean | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<CustomerTierFilter> | null | undefined;
  /** Comparator for the customer tier position. */
  position?: NumberComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Changes to an existing customer. Omit fields to keep their values; domains and externalIds replace their respective lists. For integration-managed customers, fields controlled by the integration are ignored, and a request with no editable fields fails. */
export type CustomerUpdateInput = {
  /** The replacement list of business email domains, such as acme.com. Use [] to remove all domains, or omit to keep them. Public email domains and domains used by another customer, including an archived customer, are not allowed. */
  domains?: Array<string> | null | undefined;
  /** The replacement list of external-system customer IDs. Use [] to remove them, or omit to keep them. IDs must be unique across the workspace; if mainSourceId is set, keep that ID in this list or change or clear mainSourceId in the same request. */
  externalIds?: Array<string> | null | undefined;
  /** The URL of the customer's logo image. */
  logoUrl?: string | null | undefined;
  /** The primary external ID. Must remain in externalIds; null clears it. May also change the customer name to the source’s name. */
  mainSourceId?: string | null | undefined;
  /** The updated name of the customer. */
  name?: string | null | undefined;
  /** The customer owner’s user UUID. Null removes the owner; application accounts cannot own customers. */
  ownerId?: string | null | undefined;
  /** Annual revenue in whole units of the workspace’s configured revenue currency. Null clears the value. */
  revenue?: number | null | undefined;
  /** The size of the customer organization (e.g., number of employees). */
  size?: number | null | undefined;
  /** The ID of the Slack channel to link to this customer. Set to null to unlink the current channel. */
  slackChannelId?: string | null | undefined;
  /** The identifier of the customer status to set. */
  statusId?: string | null | undefined;
  /** The customer tier UUID. Null removes the tier. */
  tierId?: string | null | undefined;
};

/** Identifiers and account details for finding or creating a customer. Supply matching information through id, externalId, slackChannelId, or domains. If no match is found, name is required. Updates through this input can override integration-managed fields. */
export type CustomerUpsertInput = {
  /** Business email domains used to find the customer. For an existing match, this replaces the customer’s domain list; use [] to remove the domains. Public email domains and domains assigned to another customer are not allowed. */
  domains?: Array<string> | null | undefined;
  /** An external-system ID used to find the customer. Added to externalIds when creating a customer; does not add or replace externalIds on an existing match. */
  externalId?: string | null | undefined;
  /** The customer UUID to match. If no customer matches the supplied identifiers, this becomes the new customer’s UUID; omit to generate one. */
  id?: string | null | undefined;
  /** The URL of the customer's logo image. */
  logoUrl?: string | null | undefined;
  /** The name of the customer. Required when creating a new customer. */
  name?: string | null | undefined;
  /** The identifier of the user to assign as the owner of the customer. */
  ownerId?: string | null | undefined;
  /** Annual revenue in whole units of the workspace’s configured revenue currency. Null clears the value. */
  revenue?: number | null | undefined;
  /** The size of the customer organization (e.g., number of employees). */
  size?: number | null | undefined;
  /** The ID of the Slack channel to link to this customer. */
  slackChannelId?: string | null | undefined;
  /** The identifier of the customer status to set. */
  statusId?: string | null | undefined;
  /** The identifier of the customer tier to assign. Cannot be used together with tierName. */
  tierId?: string | null | undefined;
  /** The customer tier’s name or display name. An existing matching tier is reused; otherwise a tier is created, which requires permission to manage customer settings. Use this when importing named tiers, or use tierId to select a known tier. The two fields cannot be combined. */
  tierName?: string | null | undefined;
};

/** Conditions used to select cycles. Supplied fields are combined with AND; use `or` to accept alternatives and `and` to group conditions. */
export type CycleFilter = {
  /** Conditions that the cycle must all match. These are combined with the other fields in this filter. */
  and?: Array<CycleFilter> | null | undefined;
  /** Conditions on the time the cycle was closed. This is distinct from its scheduled end time. */
  completedAt?: DateComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the cycle’s end time, which can change when a cycle is completed early. */
  endsAt?: DateComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the inherited cycle ID. */
  inheritedFromId?: IdComparator | null | undefined;
  /** Whether the current time falls within the cycle’s start and end times. Use team to restrict the result to one team’s schedule. */
  isActive?: BooleanComparator | null | undefined;
  /** Whether the cycle’s start time is in the future. This can match several upcoming cycles; use isNext for only the next one per team. */
  isFuture?: BooleanComparator | null | undefined;
  /** Whether the cycle has completed and its next numbered cycle has not started yet. This identifies the completed cycle during the team’s gap between cycles. */
  isInCooldown?: BooleanComparator | null | undefined;
  /** Whether this is the team’s next upcoming, uncompleted and unarchived cycle. Combine with team to select one team’s next cycle. */
  isNext?: BooleanComparator | null | undefined;
  /** Whether the cycle’s end time has passed. This is independent of whether its completion step has run. */
  isPast?: BooleanComparator | null | undefined;
  /** Whether this is the team’s most recently completed, unarchived cycle. A past end time alone does not make a cycle the previous one. */
  isPrevious?: BooleanComparator | null | undefined;
  /** Filters that the cycles issues must satisfy. */
  issues?: IssueCollectionFilter | null | undefined;
  /** Comparator for the cycle name. */
  name?: StringComparator | null | undefined;
  /** Conditions on the positive cycle number within a team. Combine with team when you need a specific cycle, since different teams can have the same number. */
  number?: NumberComparator | null | undefined;
  /** Alternative conditions; the cycle must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<CycleFilter> | null | undefined;
  /** Conditions on the cycle’s scheduled start time. */
  startsAt?: DateComparator | null | undefined;
  /** Filters that the cycles team must satisfy. */
  team?: TeamFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** When an issue was added relative to its cycle. */
export type CyclePeriod =
  /** Added at or after the cycle ended. */
  | 'after'
  /** Added before the cycle or during its first 24 hours. */
  | 'before'
  /** Added after the first 24 hours and before the cycle ended. */
  | 'during';

/** Conditions on when an issue joined its cycle relative to the cycle’s schedule. This uses the recorded cycle assignment time, not the issue’s creation time. */
export type CyclePeriodComparator = {
  /** Matches the given value. */
  eq?: CyclePeriod | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<CyclePeriod> | null | undefined;
  /** Excludes the given value. */
  neq?: CyclePeriod | null | undefined;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<CyclePeriod> | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
};

/** Compares timestamps at millisecond precision. Accepts ISO 8601 timestamps or durations relative to when the filter runs; `{ gte: "-P7D" }` includes times from seven days ago onward. Combine `gte` and `lt` for a time window. A YYYY-MM-DD value means midnight in `timezone`, or UTC by default, so equality with a date does not match the whole day. Use `today` to match the whole current day. */
export type DateComparator = {
  /** Matches the given value. */
  eq?: unknown;
  /** Matches values greater than the given value. */
  gt?: unknown;
  /** Matches values greater than or equal to the given value. */
  gte?: unknown;
  /** Values to include in the match. For scalar comparisons, matches any listed value. An empty list matches nothing. */
  in?: Array<unknown> | null | undefined;
  /** Matches values less than the given value. */
  lt?: unknown;
  /** Matches values less than or equal to the given value. */
  lte?: unknown;
  /** Excludes the given value. */
  neq?: unknown;
  /** Values to exclude from the match. For scalar comparisons, an empty list adds no restriction. */
  nin?: Array<unknown> | null | undefined;
  /** Timezone for calendar dates. Saved views use one timezone for all date filters. */
  timezone?: string | null | undefined;
  /** Matches today's calendar day, or its complement when false. Uses timezone, defaulting to UTC. */
  today?: boolean | null | undefined;
};

/** Conditions used to select documents. Supplied fields are combined with AND; use `or` to accept alternatives and `and` to group conditions. */
export type DocumentFilter = {
  /** Conditions that the document must all match. These are combined with the other fields in this filter. */
  and?: Array<DocumentFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the user who created the document, independent of its current owner. */
  creator?: UserFilter | null | undefined;
  /** Conditions on the cycle that contains the document. */
  cycle?: CycleFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Conditions on the initiative that contains the document. */
  initiative?: InitiativeFilter | null | undefined;
  /** Conditions on whether the document is at the workspace level. Use `eq: true` for workspace documents and `eq: false` to leave them out. */
  isWorkspaceLevel?: BooleanComparator | null | undefined;
  /** Conditions on the issue that contains the document. This selects attached documents, not the issue’s own description. */
  issue?: IssueFilter | null | undefined;
  /** Alternative conditions; the document must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<DocumentFilter> | null | undefined;
  /** Conditions on the document’s owner. Use null: true for documents without an owner; ownership is separate from the creator and most recent editor. */
  owner?: NullableUserFilter | null | undefined;
  /** Filters that the document's parent document must satisfy. Use `null: true` for documents that are not sub-documents. */
  parentDocument?: NullableDocumentFilter | null | undefined;
  /** Filters that the user owning the personal space of a personal document must satisfy. Use `null: false` for personal documents. */
  personalUser?: NullableUserFilter | null | undefined;
  /** Conditions on the project that contains the document. This selects documents directly associated with a project, not documents attached to that project’s issues. */
  project?: ProjectFilter | null | undefined;
  /** Conditions on the release that contains the document. */
  release?: ReleaseFilter | null | undefined;
  /** Comparator for the document's searchable content. */
  searchableContent?: ContentComparator | null | undefined;
  /** Filters that the users the document is shared with must satisfy, at any role. The owner of a personal document is not one of them. */
  sharedWith?: UserCollectionFilter | null | undefined;
  /** Conditions on the document’s short URL identifier. This differs from its UUID and title. */
  slugId?: StringComparator | null | undefined;
  /** Conditions on the team directly associated with the document. Use null: true when no team is set on the document. */
  team?: NullableTeamFilter | null | undefined;
  /** Conditions on the document title. This does not search the document’s body. */
  title?: StringComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Compares project or initiative IDs. Accepts UUIDs, generated identifiers, and custom identifiers in the current workspace. Unresolved identifiers match nothing in `eq` or `in` and are ignored in `neq` or `nin`. All supplied conditions must match. */
export type EntityIdentifierIdComparator = {
  /** Matches the given value. */
  eq?: string | number | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<string | number> | null | undefined;
  /** Excludes the given value. */
  neq?: string | number | null | undefined;
  /** Excludes every value in the list. An empty list adds no restriction. */
  nin?: Array<string | number> | null | undefined;
};

/** Compares numeric issue estimates, using the values from each issue's team estimate scale. Use `{ null: true }` to find issues without an estimate. Without `and` or `or`, all supplied comparisons must match. When supplied, `and` or `or` replaces the direct comparisons; `and` takes precedence if both are present. */
export type EstimateComparator = {
  /** Requires every listed estimate filter to match. Replaces direct comparisons and `or`; put the comparisons you need inside this list. An empty list adds no restriction. */
  and?: Array<NullableNumberComparator> | null | undefined;
  /** Matches the given value. */
  eq?: number | null | undefined;
  /** Matches values greater than the given value. */
  gt?: number | null | undefined;
  /** Matches values greater than or equal to the given value. */
  gte?: number | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<number> | null | undefined;
  /** Matches values less than the given value. */
  lt?: number | null | undefined;
  /** Matches values less than or equal to the given value. */
  lte?: number | null | undefined;
  /** Excludes the given value. */
  neq?: number | null | undefined;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<number> | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
  /** Requires at least one listed estimate filter to match. For example, combine `{ null: true }` and `{ gte: 5 }` to find unestimated issues or estimates of at least 5. Replaces direct comparisons and is ignored when `and` is supplied. An empty list adds no restriction. */
  or?: Array<NullableNumberComparator> | null | undefined;
};

/** Compares resource UUIDs by equality or list membership. All supplied conditions must match. Use `in` to fetch a known set of resources; an empty `in` list matches nothing. Human-readable identifiers are accepted only by the entity-specific ID comparators. */
export type IdComparator = {
  /** Matches the given value. */
  eq?: string | number | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<string | number> | null | undefined;
  /** Excludes the given value. */
  neq?: string | number | null | undefined;
  /** Excludes every value in the list. An empty list adds no restriction. */
  nin?: Array<string | number> | null | undefined;
};

/** Filters a related collection of initiatives. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type InitiativeCollectionFilter = {
  /** Not supported. Initiative activity is not stored on the server, so filters that set this field are rejected. */
  activityType?: StringComparator | null | undefined;
  /** Conditions on this initiative’s parent initiatives and their ancestors. For example, some: { id: { eq: ID } } finds descendants of the specified initiative. */
  ancestors?: InitiativeCollectionFilter | null | undefined;
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<InitiativeCollectionFilter> | null | undefined;
  /** Comparator for the initiative canceled at date. */
  canceledAt?: NullableDateComparator | null | undefined;
  /** Comparator for the initiative completed at date. */
  completedAt?: NullableDateComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the initiative creator must satisfy. */
  creator?: NullableUserFilter | null | undefined;
  /** Comparator for the initiative's custom identifier. */
  customIdentifier?: NullableStringComparator | null | undefined;
  /** Filters that needs to be matched by all initiatives. */
  every?: InitiativeFilter | null | undefined;
  /** Comparator for the initiative health: onTrack, atRisk, offTrack */
  health?: StringComparator | null | undefined;
  /** The initiative’s health after accounting for the age of its latest update and its reminder schedule. Accepts onTrack, atRisk, offTrack, outdated, or noUpdate. */
  healthWithAge?: StringComparator | null | undefined;
  /** Comparator for the identifier. */
  id?: EntityIdentifierIdComparator | null | undefined;
  /** Conditions on updates published directly to this initiative. Updates on sub-initiatives are not included in this collection. */
  initiativeUpdates?: InitiativeUpdatesCollectionFilter | null | undefined;
  /** Filters that the initiative labels must satisfy. */
  labels?: InitiativeLabelCollectionFilter | null | undefined;
  /** Conditions on the initiative’s own lead team. Use { null: true } to find workspace-level initiatives. */
  leadTeam?: NullableTeamFilter | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Comparator for the initiative name. */
  name?: StringComparator | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<InitiativeCollectionFilter> | null | undefined;
  /** Filters that the initiative owner must satisfy. */
  owner?: NullableUserFilter | null | undefined;
  /** Comparator for the initiative priority. */
  priority?: NullableNumberComparator | null | undefined;
  /** Conditions on distinct accessible projects linked to this initiative or its sub-initiatives. A project linked through several sub-initiatives is counted once. */
  projects?: ProjectCollectionFilter | null | undefined;
  /** Comparator for the initiative's name and summary. */
  searchableContent?: ContentComparator | null | undefined;
  /** Comparator for the initiative slug ID. */
  slugId?: StringComparator | null | undefined;
  /** Filters that needs to be matched by some initiatives. */
  some?: InitiativeFilter | null | undefined;
  /** Comparator for the initiative started at date. */
  startedAt?: NullableDateComparator | null | undefined;
  /** Comparator for the initiative status: Proposed, Planned, Active, Completed, Canceled */
  status?: StringComparator | null | undefined;
  /** Comparator for the initiative target date. */
  targetDate?: NullableDateComparator | null | undefined;
  /** Conditions on teams contributing through projects or lead-team associations. When team initiatives are available, this also accounts for sub-initiative projects and lead teams in the initiative hierarchy. Use leadTeam to filter only the initiative’s own lead team. */
  teams?: TeamCollectionFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters initiatives by status, health, dates, ownership, labels, hierarchy, or related projects. Supplied conditions must match together; use and and or to combine nested filters. */
export type InitiativeFilter = {
  /** Not supported. Initiative activity is not stored on the server, so filters that set this field are rejected. */
  activityType?: StringComparator | null | undefined;
  /** Conditions on this initiative’s parent initiatives and their ancestors. For example, some: { id: { eq: ID } } finds descendants of the specified initiative. */
  ancestors?: InitiativeCollectionFilter | null | undefined;
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<InitiativeFilter> | null | undefined;
  /** Comparator for the initiative canceled at date. */
  canceledAt?: NullableDateComparator | null | undefined;
  /** Comparator for the initiative completed at date. */
  completedAt?: NullableDateComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the initiative creator must satisfy. */
  creator?: NullableUserFilter | null | undefined;
  /** Comparator for the initiative's custom identifier. */
  customIdentifier?: NullableStringComparator | null | undefined;
  /** Comparator for the initiative health: onTrack, atRisk, offTrack */
  health?: StringComparator | null | undefined;
  /** The initiative’s health after accounting for the age of its latest update and its reminder schedule. Accepts onTrack, atRisk, offTrack, outdated, or noUpdate. */
  healthWithAge?: StringComparator | null | undefined;
  /** Comparator for the identifier. */
  id?: EntityIdentifierIdComparator | null | undefined;
  /** Conditions on updates published directly to this initiative. Updates on sub-initiatives are not included in this collection. */
  initiativeUpdates?: InitiativeUpdatesCollectionFilter | null | undefined;
  /** Filters that the initiative labels must satisfy. */
  labels?: InitiativeLabelCollectionFilter | null | undefined;
  /** Conditions on the initiative’s own lead team. Use { null: true } to find workspace-level initiatives. */
  leadTeam?: NullableTeamFilter | null | undefined;
  /** Comparator for the initiative name. */
  name?: StringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<InitiativeFilter> | null | undefined;
  /** Filters that the initiative owner must satisfy. */
  owner?: NullableUserFilter | null | undefined;
  /** Comparator for the initiative priority. */
  priority?: NullableNumberComparator | null | undefined;
  /** Conditions on distinct accessible projects linked to this initiative or its sub-initiatives. A project linked through several sub-initiatives is counted once. */
  projects?: ProjectCollectionFilter | null | undefined;
  /** Comparator for the initiative's name and summary. */
  searchableContent?: ContentComparator | null | undefined;
  /** Comparator for the initiative slug ID. */
  slugId?: StringComparator | null | undefined;
  /** Comparator for the initiative started at date. */
  startedAt?: NullableDateComparator | null | undefined;
  /** Comparator for the initiative status: Proposed, Planned, Active, Completed, Canceled */
  status?: StringComparator | null | undefined;
  /** Comparator for the initiative target date. */
  targetDate?: NullableDateComparator | null | undefined;
  /** Conditions on teams contributing through projects or lead-team associations. When team initiatives are available, this also accounts for sub-initiative projects and lead teams in the initiative hierarchy. Use leadTeam to filter only the initiative’s own lead team. */
  teams?: TeamCollectionFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters a related collection of initiative labels. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type InitiativeLabelCollectionFilter = {
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<InitiativeLabelCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the initiative labels creator must satisfy. */
  creator?: NullableUserFilter | null | undefined;
  /** Filters that needs to be matched by all initiative labels. */
  every?: InitiativeLabelFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for whether the label is a group label. */
  isGroup?: BooleanComparator | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Comparator for the name. */
  name?: StringComparator | null | undefined;
  /** True matches an unset label list, which is different from an empty list. Use length: { eq: 0 } to find initiatives without labels. */
  null?: boolean | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<InitiativeLabelCollectionFilter> | null | undefined;
  /** Conditions on the label group containing this label. This filters group properties, such as its name, rather than the child label itself. */
  parent?: InitiativeLabelFilter | null | undefined;
  /** Filters that needs to be matched by some initiative labels. */
  some?: InitiativeLabelCollectionFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters initiative labels by name, creator, or parent label group. Supplied conditions must match together; use and and or to combine nested filters. */
export type InitiativeLabelFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<InitiativeLabelFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the initiative labels creator must satisfy. */
  creator?: NullableUserFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for whether the label is a group label. */
  isGroup?: BooleanComparator | null | undefined;
  /** Comparator for the name. */
  name?: StringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<InitiativeLabelFilter> | null | undefined;
  /** Conditions on the label group containing this label. This filters group properties, such as its name, rather than the child label itself. */
  parent?: InitiativeLabelFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters a related collection of initiative updates. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type InitiativeUpdatesCollectionFilter = {
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<InitiativeUpdatesCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that needs to be matched by all initiative updates. */
  every?: InitiativeUpdatesFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<InitiativeUpdatesCollectionFilter> | null | undefined;
  /** Filters that needs to be matched by some initiative updates. */
  some?: InitiativeUpdatesFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters initiative updates by ID or creation and update timestamps. Supplied conditions must match together; use and and or to combine nested filters. */
export type InitiativeUpdatesFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<InitiativeUpdatesFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<InitiativeUpdatesFilter> | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Conditions on a collection of issues. Use some to require a matching item, every to check the whole collection, or length to check its size. Direct issue fields act as some only when no and, or, some, every, or length clause is supplied. */
export type IssueCollectionFilter = {
  /** Comparator for the issue's accumulatedStateUpdatedAt date. */
  accumulatedStateUpdatedAt?: NullableDateComparator | null | undefined;
  /** Filters that the issue's activities must satisfy. */
  activity?: ActivityCollectionFilter | null | undefined;
  /** Conditions on when the issue joined its current cycle. Changing cycles resets this time; removing the cycle clears it. */
  addedToCycleAt?: NullableDateComparator | null | undefined;
  /** Conditions on when the issue joined its cycle. before includes the cycle’s first 24 hours; during covers the remaining time before closure, and after covers times at or after closure. */
  addedToCyclePeriod?: CyclePeriodComparator | null | undefined;
  /** Conditions on when the issue joined its current project. Changing projects resets this time; removing the project clears it. Issues added to a project before this time was recorded have none. */
  addedToProjectAt?: NullableDateComparator | null | undefined;
  /** Compares the elapsed time from creation to the start of the query's database transaction. The duration is null for completed or canceled issues. Accepts ISO 8601 durations or milliseconds. */
  ageTime?: NullableDurationComparator | null | undefined;
  /** Collection conditions that must all match. Different some branches can be satisfied by different issues. */
  and?: Array<IssueCollectionFilter> | null | undefined;
  /** Conditions on when the issue was archived. Also set includeArchived on the query; a filter alone does not include records excluded by the query’s archive setting. */
  archivedAt?: NullableDateComparator | null | undefined;
  /** Conditions on the assigned user. For example, null: true finds unassigned issues, while id: { eq: "user-uuid" } selects one assignee. */
  assignee?: NullableUserFilter | null | undefined;
  /** Conditions on the issue’s external links. For example, some with a URL or sourceType condition finds issues with at least one matching attachment. */
  attachments?: AttachmentCollectionFilter | null | undefined;
  /** Conditions on when the issue was automatically archived. Include archived issues in the query to find them; restoring an issue clears this value. */
  autoArchivedAt?: NullableDateComparator | null | undefined;
  /** Conditions on when the issue was automatically closed after inactivity. The value is cleared when its status changes. */
  autoClosedAt?: NullableDateComparator | null | undefined;
  /** Conditions on when the issue entered a canceled or duplicate status. The value is cleared when the issue leaves those status types. */
  canceledAt?: NullableDateComparator | null | undefined;
  /** Conditions on direct sub-issues. Use some for a matching child, every for all children, or length to count them. This does not search all descendants recursively. */
  children?: IssueCollectionFilter | null | undefined;
  /** Conditions on comments linked directly to the issue, including replies. Inline comments on the issue description are linked through documentContent and are not included by this filter. */
  comments?: CommentCollectionFilter | null | undefined;
  /** Conditions on the recorded completion time. Use null: false to require a completion time, or a date range to find issues completed during that period. */
  completedAt?: NullableDateComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the issues creator must satisfy. */
  creator?: NullableUserFilter | null | undefined;
  /** Conditions on the number of distinct customers with active requests linked to the issue. Requests without a customer record each count separately. Supply one comparison; to apply a range, put separate customerCount conditions in and. */
  customerCount?: NumberComparator | null | undefined;
  /** Conditions on the number of distinct customers with active, important requests linked to the issue. Important requests without a customer record each count separately. Supply one comparison; to apply a range, put separate customerImportantCount conditions in and. */
  customerImportantCount?: NumberComparator | null | undefined;
  /** Conditions on the assigned cycle. Use null: true for issues without a cycle or whose team has cycles disabled. Use null: false to require an assigned cycle on a team with cycles enabled. Other cycle comparisons do not require cycles to be enabled. */
  cycle?: NullableCycleFilter | null | undefined;
  /** Compares the elapsed time from work starting to completion. The duration is null if either timestamp is missing. Accepts ISO 8601 durations or milliseconds. */
  cycleTime?: NullableDurationComparator | null | undefined;
  /** Filters that the issue's delegated agent must satisfy. */
  delegate?: NullableUserFilter | null | undefined;
  /** Conditions on the issue’s stored description text. Use null to find issues without a stored description, or text comparisons to match its contents. */
  description?: NullableStringComparator | null | undefined;
  /** Conditions on the due date, without a time of day. Use null: true for issues without a due date. */
  dueDate?: NullableTimelessDateComparator | null | undefined;
  /** Conditions on the stored numeric estimate in the team’s scale. Use null to find unestimated issues; zero is a separate, explicit estimate. */
  estimate?: EstimateComparator | null | undefined;
  /** Requires at least one related issue and requires every related issue to match these conditions. Use length: { eq: 0 } to find an empty collection. */
  every?: IssueFilter | null | undefined;
  /** Comparator for filtering issues bucketed as having active agent sessions, no closed agent pull requests, and no merged agent pull requests. */
  hasActiveAgentSessions?: RelationExistsComparator | null | undefined;
  /** Whether another issue blocks this issue, with both issues still open. A link with a closed issue counts under hasRelatedRelations instead. */
  hasBlockedByRelations?: RelationExistsComparator | null | undefined;
  /** Whether this issue blocks another issue, with both issues still open. A link with a closed issue counts under hasRelatedRelations instead. */
  hasBlockingRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues bucketed as having all agent sessions dismissed or closed, and no merged agent pull requests. */
  hasDismissedAgentSessions?: RelationExistsComparator | null | undefined;
  /** Whether other issues have been marked as duplicates of this issue. This checks incoming duplicate links, not whether this issue is itself a duplicate. */
  hasDuplicateRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues bucketed as having an errored agent session, no active sessions, and no merged agent pull requests. */
  hasErroredAgentSessions?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have agent-session-linked pull requests that were merged. */
  hasMergedAgentPullRequests?: RelationExistsComparator | null | undefined;
  /** Whether the issue has a related link in either direction. Blocking links also count as related when either issue is closed; open blocking relationships are covered by hasBlockingRelations and hasBlockedByRelations. */
  hasRelatedRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have been shared with users outside of the team. */
  hasSharedUsers?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested assignees. */
  hasSuggestedAssignees?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested labels. */
  hasSuggestedLabels?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested projects. */
  hasSuggestedProjects?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested related issues. */
  hasSuggestedRelatedIssues?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested similar issues. */
  hasSuggestedSimilarIssues?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested teams. */
  hasSuggestedTeams?: RelationExistsComparator | null | undefined;
  /** Matches the issue UUID or human-readable identifier, such as ENG-123. Use number with a team filter when matching only the numeric portion. */
  id?: IssueIdComparator | null | undefined;
  /** Conditions on assigned labels. Use some for at least one matching label, every to constrain all labels, or length: { eq: 0 } for unlabeled issues. Separate some conditions in and can require different labels on the same issue. */
  labels?: IssueLabelCollectionFilter | null | undefined;
  /** Filters that the last applied template must satisfy. */
  lastAppliedTemplate?: NullableTemplateFilter | null | undefined;
  /** Compares the elapsed time from creation to completion. The duration is null for issues without a completion time. Accepts ISO 8601 durations or milliseconds. */
  leadTime?: NullableDurationComparator | null | undefined;
  /** Conditions on the total number of related issues, independent of some or every. Use eq: 0 to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Conditions on customer requests linked to the issue. Use some to require a matching request or length to count linked requests. */
  needs?: CustomerNeedCollectionFilter | null | undefined;
  /** Matches the issue number within its team. Numbers are not unique across teams, so combine this with team when looking for a specific issue. */
  number?: NumberComparator | null | undefined;
  /** Alternative collection conditions; at least one must match. Other collection clauses at this level still apply. An empty list adds no condition. */
  or?: Array<IssueCollectionFilter> | null | undefined;
  /** Conditions on the immediate parent issue. Use null: true to find top-level issues, or an ID condition to find direct sub-issues of one parent. */
  parent?: NullableIssueFilter | null | undefined;
  /** Conditions on the numeric priority: 0 = No priority, 1 = Urgent, 2 = High, 3 = Medium, 4 = Low. Lower nonzero values mean higher priority. */
  priority?: NullableNumberComparator | null | undefined;
  /** Conditions on the assigned project. Use null: true for issues without a project; otherwise the project must match the supplied conditions. */
  project?: NullableProjectFilter | null | undefined;
  /** Filters that the issues project milestone must satisfy. */
  projectMilestone?: NullableProjectMilestoneFilter | null | undefined;
  /** Conditions on emoji reactions added directly to the issue. Reactions on its comments are filtered through comments.reactions. */
  reactions?: ReactionCollectionFilter | null | undefined;
  /** [ALPHA] Filters that the recurring issue template must satisfy. */
  recurringIssueTemplate?: NullableTemplateFilter | null | undefined;
  /** Conditions on releases linked to the issue. An issue can belong to several releases; use some to require a matching release or length to count them. */
  releases?: ReleaseCollectionFilter | null | undefined;
  /** Comparator for the issues content. */
  searchableContent?: ContentComparator | null | undefined;
  /** Filters that users the issue has been shared with must satisfy. */
  sharedWith?: UserCollectionFilter | null | undefined;
  /** Conditions on the SLA deadline. A deadline before now does not by itself mean the SLA was missed; use slaStatus to distinguish unfinished breaches from completed outcomes. */
  slaBreachesAt?: NullableDateComparator | null | undefined;
  /** Conditions on the current SLA risk or outcome. Use null: true for issues without an SLA status, including canceled issues and issues without an SLA. */
  slaStatus?: SlaStatusComparator | null | undefined;
  /** Filters that the issues snoozer must satisfy. */
  snoozedBy?: NullableUserFilter | null | undefined;
  /** Conditions on when the issue’s triage snooze ends. Use null: true for issues without a recorded snooze time. */
  snoozedUntilAt?: NullableDateComparator | null | undefined;
  /** Requires at least one related issue to match these conditions. An empty collection does not match. */
  some?: IssueFilter | null | undefined;
  /** Filters that the source must satisfy. */
  sourceMetadata?: SourceMetadataComparator | null | undefined;
  /** Conditions on when work started. Use null: true for issues with no recorded start time; moving back to triage, backlog, or an unstarted status clears it. */
  startedAt?: NullableDateComparator | null | undefined;
  /** Conditions on the issue’s current status. Filter by type, such as started or completed, to match the same workflow category across teams with different status names and IDs. */
  state?: WorkflowStateFilter | null | undefined;
  /** Filters that issue subscribers must satisfy. */
  subscribers?: UserCollectionFilter | null | undefined;
  /** Filters that the issue's suggestions must satisfy. */
  suggestions?: IssueSuggestionCollectionFilter | null | undefined;
  /** Filters that the issues team must satisfy. */
  team?: TeamFilter | null | undefined;
  /** Conditions on the issue title. This does not search descriptions or comments. */
  title?: StringComparator | null | undefined;
  /** Compares the elapsed time from entering triage to leaving triage. The duration is null if either timestamp is missing. Accepts ISO 8601 durations or milliseconds. */
  triageTime?: NullableDurationComparator | null | undefined;
  /** Conditions on when the issue last left triage. The value is unset before triage is completed and after re-entering triage. */
  triagedAt?: NullableDateComparator | null | undefined;
  /** Conditions on the team whose triage the issue last left. It stays set when the issue later moves to another team. Use null: true for issues without a recorded team, including issues triaged before the team was recorded. */
  triagedFromTeam?: NullableTeamFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** The details for a new issue. Choose a team and provide a title, or use templateId to take the title and other defaults from a template. A template can also create sub-issues; supplied field values override its defaults, while supplied labels are combined with the template’s labels. */
export type IssueCreateInput = {
  /** The UUID of the user responsible for the issue. Omit it to use the template’s assignee, if any, or pass null to leave that default unset. Team triage rules can still assign an unassigned issue. */
  assigneeId?: string | null | undefined;
  /** Completion time for an imported issue. Requires createdAt and a completed status; must be in the past and not before createdAt. */
  completedAt?: unknown;
  /** Display name credited with creating the issue. Available only to OAuth applications using actor=app. */
  createAsUser?: string | null | undefined;
  /** Creation time for imported issues. Must be in the past. Defaults to the current time. */
  createdAt?: unknown;
  /** The UUID of a cycle in the issue’s team. When a cycle is supplied without a status, the issue starts in the team’s default unstarted status. Team cycle settings can also assign a cycle automatically when you leave this unset. */
  cycleId?: string | null | undefined;
  /** The UUID of an agent user to delegate work to. Delegation can start an agent session on the issue and requires permission to invoke that agent. */
  delegateId?: string | null | undefined;
  /** The issue’s description in Markdown. Use it for the context, requirements, and links that do not belong in the title. When creating from a template, a supplied description replaces the template’s description. */
  description?: string | null | undefined;
  /** Avatar URL for createAsUser. Requires createAsUser and an OAuth application using actor=app. */
  displayIconUrl?: string | null | undefined;
  /** Due date in YYYY-MM-DD format, without a time or time zone. */
  dueDate?: unknown;
  /** The numeric estimate, from 0 to 64. Linear maps it to the nearest value in the team’s configured scale; use numeric values even for T-shirt sizes. Zero is accepted only when the team allows it. Omit to use the template’s estimate, if any, or pass null for no estimate. */
  estimate?: number | null | undefined;
  /** The identifier in UUID v4 format. If none is provided, the backend will generate one. */
  id?: string | null | undefined;
  /** The UUIDs of labels to apply. Labels must be available to the issue’s team, and a single-select group can contribute at most one label. When using a template, these labels are combined with its labels, with your choice taking precedence within a single-select group. */
  labelIds?: Array<string> | null | undefined;
  /** UUID of the template to record as last applied. Use templateId to apply its values. */
  lastAppliedTemplateId?: string | null | undefined;
  /** The UUID or identifier of an existing parent issue, such as ENG-123. Setting this makes the new issue a sub-issue; the parent can belong to another team if you can access it. */
  parentId?: string | null | undefined;
  /** Keep the supplied sortOrder instead of placing the issue first in its status. Defaults to false. */
  preserveSortOrderOnCreate?: boolean | null | undefined;
  /** The priority of the issue. 0 = No priority, 1 = Urgent, 2 = High, 3 = Medium, 4 = Low. */
  priority?: number | null | undefined;
  /** Position among issues with the same priority. Lower values appear first. */
  prioritySortOrder?: number | null | undefined;
  /** UUID or identifier of the project, such as P-LIN-123. The project must include the issue’s team. If omitted for a sub-issue, the parent’s project is used when it includes that team; null leaves the issue without a project. */
  projectId?: string | null | undefined;
  /** The UUID of a milestone in the project supplied in projectId. A milestone cannot be assigned without its project. */
  projectMilestoneId?: string | null | undefined;
  /** The UUID of a comment whose issue should be linked to the new issue. If the comment belongs to an issue, Linear creates a related-issue relation between that issue and the new one. */
  referenceCommentId?: string | null | undefined;
  /** The UUIDs of releases to associate with the new issue. Requires release management to be available in the workspace; the releases must exist and be accessible to you. */
  releaseIds?: Array<string> | null | undefined;
  /** The time at which the issue will breach its SLA. Requires SLA access on the workspace, an open issue status, and a time after slaStartedAt (or the current time if slaStartedAt is omitted). Setting an SLA clears dueDate. */
  slaBreachesAt?: unknown;
  /** The time at which the issue’s SLA started. Requires slaBreachesAt to be set on the same request, cannot be in the future, and must be before slaBreachesAt. Defaults to the current time when slaBreachesAt is provided without slaStartedAt. */
  slaStartedAt?: unknown;
  /** The SLA day count type for the issue. Whether SLA should be business days only or calendar days (default). */
  slaType?: SlaDayCountType | null | undefined;
  /** Position in manually sorted lists. Lower values appear first. Set preserveSortOrderOnCreate to keep this position. */
  sortOrder?: number | null | undefined;
  /** The UUID of the comment from which this issue was created. Records the source comment on the issue; use referenceCommentId to also link to the comment’s issue. */
  sourceCommentId?: string | null | undefined;
  /** UUID of a status in the issue’s team. Defaults to the team’s initial status, or an unstarted status when cycleId is set. */
  stateId?: string | null | undefined;
  /** The position among the parent’s direct sub-issues, with lower values first. Requires parentId. If omitted, the new sub-issue is placed last; conflicting positions are adjusted. */
  subIssueSortOrder?: number | null | undefined;
  /** The UUIDs of users to subscribe to issue updates. Linear may also subscribe people involved in the issue, such as its assignee and users mentioned in the description. */
  subscriberIds?: Array<string> | null | undefined;
  /** UUID of the team that will own the issue. */
  teamId: string;
  /** The UUID of an issue template to use. Linear applies its defaults and creates any sub-issues it defines, returning the root issue. Supplied values override the template’s defaults; labelIds are combined with its labels. */
  templateId?: string | null | undefined;
  /** The title shown in issue lists and at the top of the issue. Required unless templateId is provided; when supplied with a template, it replaces the template’s title. */
  title?: string | null | undefined;
  /** Whether to apply the team’s default template. Linear selects the member or non-member default based on your team membership; if no matching default is set, creation proceeds without a template. Cannot be combined with templateId. */
  useDefaultTemplate?: boolean | null | undefined;
};

/** Conditions used to select issues. Supplied fields are combined with AND; use `or` to accept alternatives and `and` to group conditions. */
export type IssueFilter = {
  /** Comparator for the issue's accumulatedStateUpdatedAt date. */
  accumulatedStateUpdatedAt?: NullableDateComparator | null | undefined;
  /** Filters that the issue's activities must satisfy. */
  activity?: ActivityCollectionFilter | null | undefined;
  /** Conditions on when the issue joined its current cycle. Changing cycles resets this time; removing the cycle clears it. */
  addedToCycleAt?: NullableDateComparator | null | undefined;
  /** Conditions on when the issue joined its cycle. before includes the cycle’s first 24 hours; during covers the remaining time before closure, and after covers times at or after closure. */
  addedToCyclePeriod?: CyclePeriodComparator | null | undefined;
  /** Conditions on when the issue joined its current project. Changing projects resets this time; removing the project clears it. Issues added to a project before this time was recorded have none. */
  addedToProjectAt?: NullableDateComparator | null | undefined;
  /** Compares the elapsed time from creation to the start of the query's database transaction. The duration is null for completed or canceled issues. Accepts ISO 8601 durations or milliseconds. */
  ageTime?: NullableDurationComparator | null | undefined;
  /** Conditions that the issue must all match. These are combined with the other fields in this filter. */
  and?: Array<IssueFilter> | null | undefined;
  /** Conditions on when the issue was archived. Also set includeArchived on the query; a filter alone does not include records excluded by the query’s archive setting. */
  archivedAt?: NullableDateComparator | null | undefined;
  /** Conditions on the assigned user. For example, null: true finds unassigned issues, while id: { eq: "user-uuid" } selects one assignee. */
  assignee?: NullableUserFilter | null | undefined;
  /** Conditions on the issue’s external links. For example, some with a URL or sourceType condition finds issues with at least one matching attachment. */
  attachments?: AttachmentCollectionFilter | null | undefined;
  /** Conditions on when the issue was automatically archived. Include archived issues in the query to find them; restoring an issue clears this value. */
  autoArchivedAt?: NullableDateComparator | null | undefined;
  /** Conditions on when the issue was automatically closed after inactivity. The value is cleared when its status changes. */
  autoClosedAt?: NullableDateComparator | null | undefined;
  /** Conditions on when the issue entered a canceled or duplicate status. The value is cleared when the issue leaves those status types. */
  canceledAt?: NullableDateComparator | null | undefined;
  /** Conditions on direct sub-issues. Use some for a matching child, every for all children, or length to count them. This does not search all descendants recursively. */
  children?: IssueCollectionFilter | null | undefined;
  /** Conditions on comments linked directly to the issue, including replies. Inline comments on the issue description are linked through documentContent and are not included by this filter. */
  comments?: CommentCollectionFilter | null | undefined;
  /** Conditions on the recorded completion time. Use null: false to require a completion time, or a date range to find issues completed during that period. */
  completedAt?: NullableDateComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the issues creator must satisfy. */
  creator?: NullableUserFilter | null | undefined;
  /** Conditions on the number of distinct customers with active requests linked to the issue. Requests without a customer record each count separately. Supply one comparison; to apply a range, put separate customerCount conditions in and. */
  customerCount?: NumberComparator | null | undefined;
  /** Conditions on the number of distinct customers with active, important requests linked to the issue. Important requests without a customer record each count separately. Supply one comparison; to apply a range, put separate customerImportantCount conditions in and. */
  customerImportantCount?: NumberComparator | null | undefined;
  /** Conditions on the assigned cycle. Use null: true for issues without a cycle or whose team has cycles disabled. Use null: false to require an assigned cycle on a team with cycles enabled. Other cycle comparisons do not require cycles to be enabled. */
  cycle?: NullableCycleFilter | null | undefined;
  /** Compares the elapsed time from work starting to completion. The duration is null if either timestamp is missing. Accepts ISO 8601 durations or milliseconds. */
  cycleTime?: NullableDurationComparator | null | undefined;
  /** Filters that the issue's delegated agent must satisfy. */
  delegate?: NullableUserFilter | null | undefined;
  /** Conditions on the issue’s stored description text. Use null to find issues without a stored description, or text comparisons to match its contents. */
  description?: NullableStringComparator | null | undefined;
  /** Conditions on the due date, without a time of day. Use null: true for issues without a due date. */
  dueDate?: NullableTimelessDateComparator | null | undefined;
  /** Conditions on the stored numeric estimate in the team’s scale. Use null to find unestimated issues; zero is a separate, explicit estimate. */
  estimate?: EstimateComparator | null | undefined;
  /** Comparator for filtering issues bucketed as having active agent sessions, no closed agent pull requests, and no merged agent pull requests. */
  hasActiveAgentSessions?: RelationExistsComparator | null | undefined;
  /** Whether another issue blocks this issue, with both issues still open. A link with a closed issue counts under hasRelatedRelations instead. */
  hasBlockedByRelations?: RelationExistsComparator | null | undefined;
  /** Whether this issue blocks another issue, with both issues still open. A link with a closed issue counts under hasRelatedRelations instead. */
  hasBlockingRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues bucketed as having all agent sessions dismissed or closed, and no merged agent pull requests. */
  hasDismissedAgentSessions?: RelationExistsComparator | null | undefined;
  /** Whether other issues have been marked as duplicates of this issue. This checks incoming duplicate links, not whether this issue is itself a duplicate. */
  hasDuplicateRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues bucketed as having an errored agent session, no active sessions, and no merged agent pull requests. */
  hasErroredAgentSessions?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have agent-session-linked pull requests that were merged. */
  hasMergedAgentPullRequests?: RelationExistsComparator | null | undefined;
  /** Whether the issue has a related link in either direction. Blocking links also count as related when either issue is closed; open blocking relationships are covered by hasBlockingRelations and hasBlockedByRelations. */
  hasRelatedRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have been shared with users outside of the team. */
  hasSharedUsers?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested assignees. */
  hasSuggestedAssignees?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested labels. */
  hasSuggestedLabels?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested projects. */
  hasSuggestedProjects?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested related issues. */
  hasSuggestedRelatedIssues?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested similar issues. */
  hasSuggestedSimilarIssues?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested teams. */
  hasSuggestedTeams?: RelationExistsComparator | null | undefined;
  /** Matches the issue UUID or human-readable identifier, such as ENG-123. Use number with a team filter when matching only the numeric portion. */
  id?: IssueIdComparator | null | undefined;
  /** Conditions on assigned labels. Use some for at least one matching label, every to constrain all labels, or length: { eq: 0 } for unlabeled issues. Separate some conditions in and can require different labels on the same issue. */
  labels?: IssueLabelCollectionFilter | null | undefined;
  /** Filters that the last applied template must satisfy. */
  lastAppliedTemplate?: NullableTemplateFilter | null | undefined;
  /** Compares the elapsed time from creation to completion. The duration is null for issues without a completion time. Accepts ISO 8601 durations or milliseconds. */
  leadTime?: NullableDurationComparator | null | undefined;
  /** Conditions on customer requests linked to the issue. Use some to require a matching request or length to count linked requests. */
  needs?: CustomerNeedCollectionFilter | null | undefined;
  /** Matches the issue number within its team. Numbers are not unique across teams, so combine this with team when looking for a specific issue. */
  number?: NumberComparator | null | undefined;
  /** Alternative conditions; the issue must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<IssueFilter> | null | undefined;
  /** Conditions on the immediate parent issue. Use null: true to find top-level issues, or an ID condition to find direct sub-issues of one parent. */
  parent?: NullableIssueFilter | null | undefined;
  /** Conditions on the numeric priority: 0 = No priority, 1 = Urgent, 2 = High, 3 = Medium, 4 = Low. Lower nonzero values mean higher priority. */
  priority?: NullableNumberComparator | null | undefined;
  /** Conditions on the assigned project. Use null: true for issues without a project; otherwise the project must match the supplied conditions. */
  project?: NullableProjectFilter | null | undefined;
  /** Filters that the issues project milestone must satisfy. */
  projectMilestone?: NullableProjectMilestoneFilter | null | undefined;
  /** Conditions on emoji reactions added directly to the issue. Reactions on its comments are filtered through comments.reactions. */
  reactions?: ReactionCollectionFilter | null | undefined;
  /** [ALPHA] Filters that the recurring issue template must satisfy. */
  recurringIssueTemplate?: NullableTemplateFilter | null | undefined;
  /** Conditions on releases linked to the issue. An issue can belong to several releases; use some to require a matching release or length to count them. */
  releases?: ReleaseCollectionFilter | null | undefined;
  /** Comparator for the issues content. */
  searchableContent?: ContentComparator | null | undefined;
  /** Filters that users the issue has been shared with must satisfy. */
  sharedWith?: UserCollectionFilter | null | undefined;
  /** Conditions on the SLA deadline. A deadline before now does not by itself mean the SLA was missed; use slaStatus to distinguish unfinished breaches from completed outcomes. */
  slaBreachesAt?: NullableDateComparator | null | undefined;
  /** Conditions on the current SLA risk or outcome. Use null: true for issues without an SLA status, including canceled issues and issues without an SLA. */
  slaStatus?: SlaStatusComparator | null | undefined;
  /** Filters that the issues snoozer must satisfy. */
  snoozedBy?: NullableUserFilter | null | undefined;
  /** Conditions on when the issue’s triage snooze ends. Use null: true for issues without a recorded snooze time. */
  snoozedUntilAt?: NullableDateComparator | null | undefined;
  /** Filters that the source must satisfy. */
  sourceMetadata?: SourceMetadataComparator | null | undefined;
  /** Conditions on when work started. Use null: true for issues with no recorded start time; moving back to triage, backlog, or an unstarted status clears it. */
  startedAt?: NullableDateComparator | null | undefined;
  /** Conditions on the issue’s current status. Filter by type, such as started or completed, to match the same workflow category across teams with different status names and IDs. */
  state?: WorkflowStateFilter | null | undefined;
  /** Filters that issue subscribers must satisfy. */
  subscribers?: UserCollectionFilter | null | undefined;
  /** Filters that the issue's suggestions must satisfy. */
  suggestions?: IssueSuggestionCollectionFilter | null | undefined;
  /** Filters that the issues team must satisfy. */
  team?: TeamFilter | null | undefined;
  /** Conditions on the issue title. This does not search descriptions or comments. */
  title?: StringComparator | null | undefined;
  /** Compares the elapsed time from entering triage to leaving triage. The duration is null if either timestamp is missing. Accepts ISO 8601 durations or milliseconds. */
  triageTime?: NullableDurationComparator | null | undefined;
  /** Conditions on when the issue last left triage. The value is unset before triage is completed and after re-entering triage. */
  triagedAt?: NullableDateComparator | null | undefined;
  /** Conditions on the team whose triage the issue last left. It stays set when the issue later moves to another team. Use null: true for issues without a recorded team, including issues triaged before the team was recorded. */
  triagedFromTeam?: NullableTeamFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Compares issue UUIDs or full identifiers such as `ENG-123` in the current workspace. Use the complete team prefix and number, not the number alone. Unresolved identifiers match nothing in `eq` or `in` and are ignored in `neq` or `nin`. All supplied conditions must match. */
export type IssueIdComparator = {
  /** Matches the given value. */
  eq?: string | number | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<string | number> | null | undefined;
  /** Excludes the given value. */
  neq?: string | number | null | undefined;
  /** Excludes every value in the list. An empty list adds no restriction. */
  nin?: Array<string | number> | null | undefined;
};

/** Conditions on a collection of labels. Use some to require a matching item, every to check the whole collection, or length to check its size. Direct label fields act as some only when no and, or, some, every, or length clause is supplied. */
export type IssueLabelCollectionFilter = {
  /** Collection conditions that must all match. Different some branches can be satisfied by different labels. */
  and?: Array<IssueLabelCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the user who created the label. Use null: true for labels without a recorded creator. */
  creator?: NullableUserFilter | null | undefined;
  /** Requires all assigned labels to match these conditions. A filter made only of exclusions, such as id.nin, also matches an empty label list; a positive condition normally requires labels. Use length to make any nonempty requirement explicit. */
  every?: IssueLabelFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Whether the label is a group rather than an assignable child or standalone label. Group records organize their child labels and define the selection mode. */
  isGroup?: BooleanComparator | null | undefined;
  /** Conditions on the total number of related labels, independent of some or every. Use eq: 0 to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Conditions on the label or label-group name. */
  name?: StringComparator | null | undefined;
  /** Tests whether the stored label-ID list is null. An empty list is not null; use length: { eq: 0 } to find issues without labels. */
  null?: boolean | null | undefined;
  /** Alternative collection conditions; at least one must match. Other collection clauses at this level still apply. An empty list adds no condition. */
  or?: Array<IssueLabelCollectionFilter> | null | undefined;
  /** Conditions on the label group that contains this label. For example, parent: { id: { eq: "group-uuid" } } selects the group’s child labels. */
  parent?: IssueLabelFilter | null | undefined;
  /** Matches at least one assigned label against these conditions. A filter made only of exclusions, such as id.nin, also matches an empty label list. Add length: { gt: 0 } when a label must be present. */
  some?: IssueLabelFilter | null | undefined;
  /** Conditions on the team that owns the label. Use null: true for workspace labels, or a team ID to find labels scoped to that team. */
  team?: NullableTeamFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** The details for a new label or label group. Omit teamId to create a workspace label, or supply a team UUID to limit its scope. Set isGroup for a group and groupType for its selection behavior; regular labels can join a group through parentId. */
export type IssueLabelCreateInput = {
  /** Hex color, such as #EB5757. Defaults to the parent group's color, or #4EA7FC without a parent. Null is not accepted. */
  color?: string | null | undefined;
  /** Description of the label’s purpose, up to 255 characters. */
  description?: string | null | undefined;
  /** The selection mode of the label group. Defaults to singleSelect for groups and null for regular labels. */
  groupType?: LabelGroupType | null | undefined;
  /** The identifier in UUID v4 format. If none is provided, the backend will generate one. */
  id?: string | null | undefined;
  /** Create a group to hold child labels. Groups cannot be applied directly. Defaults to false. */
  isGroup?: boolean | null | undefined;
  /** Label name, from 1 to 80 characters. Emoji are not allowed. */
  name: string;
  /** UUID of an existing label group. Groups cannot be nested inside other groups. */
  parentId?: string | null | undefined;
  /** Retirement time. Set to create a retired label; omit or pass null for an active label. */
  retiredAt?: unknown;
  /** UUID of the team whose issues can use the label. Omit for a workspace label. */
  teamId?: string | null | undefined;
};

/** Conditions used to select labels. Supplied fields are combined with AND; use `or` to accept alternatives and `and` to group conditions. */
export type IssueLabelFilter = {
  /** Conditions that the label must all match. These are combined with the other fields in this filter. */
  and?: Array<IssueLabelFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the user who created the label. Use null: true for labels without a recorded creator. */
  creator?: NullableUserFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Whether the label is a group rather than an assignable child or standalone label. Group records organize their child labels and define the selection mode. */
  isGroup?: BooleanComparator | null | undefined;
  /** Conditions on the label or label-group name. */
  name?: StringComparator | null | undefined;
  /** Alternative conditions; the label must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<IssueLabelFilter> | null | undefined;
  /** Conditions on the label group that contains this label. For example, parent: { id: { eq: "group-uuid" } } selects the group’s child labels. */
  parent?: IssueLabelFilter | null | undefined;
  /** Conditions on the team that owns the label. Use null: true for workspace labels, or a team ID to find labels scoped to that team. */
  team?: NullableTeamFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** IssueSuggestion collection filtering options. */
export type IssueSuggestionCollectionFilter = {
  /** Compound filters, all of which need to be matched by the suggestion. */
  and?: Array<IssueSuggestionCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that needs to be matched by all suggestions. */
  every?: IssueSuggestionFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the collection length. */
  length?: NumberComparator | null | undefined;
  /** Compound filters, one of which need to be matched by the suggestion. */
  or?: Array<IssueSuggestionCollectionFilter> | null | undefined;
  /** Filters that needs to be matched by some suggestions. */
  some?: IssueSuggestionFilter | null | undefined;
  /** Comparator for the suggestion state. */
  state?: StringComparator | null | undefined;
  /** Filters that the suggested label must satisfy. */
  suggestedLabel?: IssueLabelFilter | null | undefined;
  /** Filters that the suggested project must satisfy. */
  suggestedProject?: NullableProjectFilter | null | undefined;
  /** Filters that the suggested team must satisfy. */
  suggestedTeam?: NullableTeamFilter | null | undefined;
  /** Filters that the suggested user must satisfy. */
  suggestedUser?: NullableUserFilter | null | undefined;
  /** Comparator for the suggestion type. */
  type?: StringComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** IssueSuggestion filtering options. */
export type IssueSuggestionFilter = {
  /** Compound filters, all of which need to be matched by the suggestion. */
  and?: Array<IssueSuggestionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Compound filters, one of which need to be matched by the suggestion. */
  or?: Array<IssueSuggestionFilter> | null | undefined;
  /** Comparator for the suggestion state. */
  state?: StringComparator | null | undefined;
  /** Filters that the suggested label must satisfy. */
  suggestedLabel?: IssueLabelFilter | null | undefined;
  /** Filters that the suggested project must satisfy. */
  suggestedProject?: NullableProjectFilter | null | undefined;
  /** Filters that the suggested team must satisfy. */
  suggestedTeam?: NullableTeamFilter | null | undefined;
  /** Filters that the suggested user must satisfy. */
  suggestedUser?: NullableUserFilter | null | undefined;
  /** Comparator for the suggestion type. */
  type?: StringComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** The selection mode of a label group. */
export type LabelGroupType =
  | 'multiSelect'
  | 'singleSelect';

/** Conditions on an optional comment relation. Use null to test whether the relation is set, or supply comment fields to filter the related record. Combine conditions with `and` or `or`. */
export type NullableCommentFilter = {
  /** Conditions that the comment must all match. These are combined with the other fields in this filter. */
  and?: Array<NullableCommentFilter> | null | undefined;
  /** Conditions on the stored comment body text. This filters the comment itself, not its quoted text or replies. */
  body?: StringComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the rich-text content being discussed, such as a document body or issue description. Use its issue or document filter to choose the enclosing resource. */
  documentContent?: NullableDocumentContentFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Filters that the comment's initiative must satisfy. */
  initiative?: NullableInitiativeFilter | null | undefined;
  /** Conditions on the initiative update being discussed. Use null: false to select comments on initiative updates. */
  initiativeUpdate?: NullableInitiativeUpdateFilter | null | undefined;
  /** Conditions on the issue directly associated with the comment. Use documentContent to filter comments attached to an issue’s description content instead. */
  issue?: NullableIssueFilter | null | undefined;
  /** Conditions on customer requests linked to the comment. Use some to require a matching request or length to count linked requests. */
  needs?: CustomerNeedCollectionFilter | null | undefined;
  /** Use true to match an unset comment relation, or false to require it to be set. Omit this field when you only want to test the related record’s properties. */
  null?: boolean | null | undefined;
  /** Alternative conditions; the comment must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<NullableCommentFilter> | null | undefined;
  /** Conditions on the thread’s root comment. Use null: true to return root comments, or null: false to return replies. An ID condition selects replies in one thread. */
  parent?: NullableCommentFilter | null | undefined;
  /** Filters that the comment's project must satisfy. */
  project?: NullableProjectFilter | null | undefined;
  /** Conditions on the project update being discussed. Use null: false to select comments on project updates. */
  projectUpdate?: NullableProjectUpdateFilter | null | undefined;
  /** Conditions on the comment’s emoji reactions. Use some with an emoji condition to find comments that received that reaction, or length to test the total reaction count. */
  reactions?: ReactionCollectionFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Conditions on the user recorded as the comment’s author. This does not match an app’s separate display attribution. */
  user?: UserFilter | null | undefined;
};

/** Filters an optional relation to customers. Use null to test whether the relation is set, or supply property conditions to filter the related object. */
export type NullableCustomerFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<NullableCustomerFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the customer's domains. */
  domains?: StringArrayComparator | null | undefined;
  /** Comparator for the customer's external IDs. */
  externalIds?: StringArrayComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the customer name. */
  name?: StringComparator | null | undefined;
  /** Filters that the customer's needs must satisfy. */
  needs?: CustomerNeedCollectionFilter | null | undefined;
  /** True matches a missing relation; false requires a relation to be set. A direct null: true condition takes precedence over other property conditions in this filter. */
  null?: boolean | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<NullableCustomerFilter> | null | undefined;
  /** Filters that the customer owner must satisfy. */
  owner?: NullableUserFilter | null | undefined;
  /** Comparator for the customer generated revenue. */
  revenue?: NumberComparator | null | undefined;
  /** Comparator for the customer size. */
  size?: NumberComparator | null | undefined;
  /** Comparator for the customer slack channel ID. */
  slackChannelId?: StringComparator | null | undefined;
  /** Filters that the customer's status must satisfy. */
  status?: CustomerStatusFilter | null | undefined;
  /** Filters that the customer's tier must satisfy. */
  tier?: CustomerTierFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Conditions on an optional cycle relation. Use null to test whether the relation is set, or supply cycle fields to filter the related record. Combine conditions with `and` or `or`. */
export type NullableCycleFilter = {
  /** Conditions that the cycle must all match. These are combined with the other fields in this filter. */
  and?: Array<NullableCycleFilter> | null | undefined;
  /** Conditions on the time the cycle was closed. This is distinct from its scheduled end time. */
  completedAt?: DateComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the cycle’s end time, which can change when a cycle is completed early. */
  endsAt?: DateComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the inherited cycle ID. */
  inheritedFromId?: IdComparator | null | undefined;
  /** Whether the current time falls within the cycle’s start and end times. Use team to restrict the result to one team’s schedule. */
  isActive?: BooleanComparator | null | undefined;
  /** Whether the cycle’s start time is in the future. This can match several upcoming cycles; use isNext for only the next one per team. */
  isFuture?: BooleanComparator | null | undefined;
  /** Whether the cycle has completed and its next numbered cycle has not started yet. This identifies the completed cycle during the team’s gap between cycles. */
  isInCooldown?: BooleanComparator | null | undefined;
  /** Whether this is the team’s next upcoming, uncompleted and unarchived cycle. Combine with team to select one team’s next cycle. */
  isNext?: BooleanComparator | null | undefined;
  /** Whether the cycle’s end time has passed. This is independent of whether its completion step has run. */
  isPast?: BooleanComparator | null | undefined;
  /** Whether this is the team’s most recently completed, unarchived cycle. A past end time alone does not make a cycle the previous one. */
  isPrevious?: BooleanComparator | null | undefined;
  /** Filters that the cycles issues must satisfy. */
  issues?: IssueCollectionFilter | null | undefined;
  /** Comparator for the cycle name. */
  name?: StringComparator | null | undefined;
  /** Use true to match an unset cycle relation, or false to require it to be set. Omit this field when you only want to test the related record’s properties. */
  null?: boolean | null | undefined;
  /** Conditions on the positive cycle number within a team. Combine with team when you need a specific cycle, since different teams can have the same number. */
  number?: NumberComparator | null | undefined;
  /** Alternative conditions; the cycle must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<NullableCycleFilter> | null | undefined;
  /** Conditions on the cycle’s scheduled start time. */
  startsAt?: DateComparator | null | undefined;
  /** Filters that the cycles team must satisfy. */
  team?: TeamFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Compares optional timestamps at millisecond precision. Accepts ISO 8601 timestamps or durations relative to when the filter runs, such as `-P7D`. Combine `gte` and `lt` for a time window. Use `{ null: true }` for missing timestamps; `nin` also includes missing values, while `neq` and range comparisons do not. */
export type NullableDateComparator = {
  /** Matches the given value. */
  eq?: unknown;
  /** Matches values greater than the given value. */
  gt?: unknown;
  /** Matches values greater than or equal to the given value. */
  gte?: unknown;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<unknown> | null | undefined;
  /** Matches values less than the given value. */
  lt?: unknown;
  /** Matches values less than or equal to the given value. */
  lte?: unknown;
  /** Excludes the given value. */
  neq?: unknown;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<unknown> | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
  /** Timezone for calendar dates. Saved views use one timezone for all date filters. */
  timezone?: string | null | undefined;
  /** Matches today's calendar day, or its complement when false. Uses timezone, defaulting to UTC. */
  today?: boolean | null | undefined;
};

/** Conditions on an optional document content relation. Use null to test whether the relation is set, or supply document content fields to filter the related record. Combine conditions with `and` or `or`. */
export type NullableDocumentContentFilter = {
  /** Conditions that the document content must all match. These are combined with the other fields in this filter. */
  and?: Array<NullableDocumentContentFilter> | null | undefined;
  /** Conditions on the stored document text, such as a document body or issue description. This does not search titles or comments. */
  content?: NullableStringComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the document whose body this content stores. */
  document?: DocumentFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Conditions on the initiative whose description this content stores. */
  initiative?: InitiativeFilter | null | undefined;
  /** Conditions on the issue whose description this content stores. */
  issue?: IssueFilter | null | undefined;
  /** Use true to match an unset document content relation, or false to require it to be set. Omit this field when you only want to test the related record’s properties. */
  null?: boolean | null | undefined;
  /** Alternative conditions; the document content must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<NullableDocumentContentFilter> | null | undefined;
  /** Conditions on the project whose description this content stores. */
  project?: ProjectFilter | null | undefined;
  /** Conditions on the project milestone whose description this content stores. */
  projectMilestone?: ProjectMilestoneFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Conditions on an optional document relation. Use null to test whether the relation is set, or supply document fields to filter the related record. Combine conditions with `and` or `or`. */
export type NullableDocumentFilter = {
  /** Conditions that the document must all match. These are combined with the other fields in this filter. */
  and?: Array<NullableDocumentFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the user who created the document, independent of its current owner. */
  creator?: UserFilter | null | undefined;
  /** Conditions on the cycle that contains the document. */
  cycle?: CycleFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Conditions on the initiative that contains the document. */
  initiative?: InitiativeFilter | null | undefined;
  /** Conditions on whether the document is at the workspace level. Use `eq: true` for workspace documents and `eq: false` to leave them out. */
  isWorkspaceLevel?: BooleanComparator | null | undefined;
  /** Conditions on the issue that contains the document. This selects attached documents, not the issue’s own description. */
  issue?: IssueFilter | null | undefined;
  /** Use true to match an unset document relation, or false to require it to be set. Omit this field when you only want to test the related record’s properties. */
  null?: boolean | null | undefined;
  /** Alternative conditions; the document must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<NullableDocumentFilter> | null | undefined;
  /** Conditions on the document’s owner. Use null: true for documents without an owner; ownership is separate from the creator and most recent editor. */
  owner?: NullableUserFilter | null | undefined;
  /** Filters that the document's parent document must satisfy. Use `null: true` for documents that are not sub-documents. */
  parentDocument?: NullableDocumentFilter | null | undefined;
  /** Filters that the user owning the personal space of a personal document must satisfy. Use `null: false` for personal documents. */
  personalUser?: NullableUserFilter | null | undefined;
  /** Conditions on the project that contains the document. This selects documents directly associated with a project, not documents attached to that project’s issues. */
  project?: ProjectFilter | null | undefined;
  /** Conditions on the release that contains the document. */
  release?: ReleaseFilter | null | undefined;
  /** Comparator for the document's searchable content. */
  searchableContent?: ContentComparator | null | undefined;
  /** Filters that the users the document is shared with must satisfy, at any role. The owner of a personal document is not one of them. */
  sharedWith?: UserCollectionFilter | null | undefined;
  /** Conditions on the document’s short URL identifier. This differs from its UUID and title. */
  slugId?: StringComparator | null | undefined;
  /** Conditions on the team directly associated with the document. Use null: true when no team is set on the document. */
  team?: NullableTeamFilter | null | undefined;
  /** Conditions on the document title. This does not search the document’s body. */
  title?: StringComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Compares optional elapsed durations using ISO 8601 duration strings or numbers in milliseconds. All supplied conditions must match. Use `{ null: true }` for missing durations; `nin` also includes missing values, while `neq` and range comparisons do not. */
export type NullableDurationComparator = {
  /** Matches the given value. */
  eq?: unknown;
  /** Matches values greater than the given value. */
  gt?: unknown;
  /** Matches values greater than or equal to the given value. */
  gte?: unknown;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<unknown> | null | undefined;
  /** Matches values less than the given value. */
  lt?: unknown;
  /** Matches values less than or equal to the given value. */
  lte?: unknown;
  /** Excludes the given value. */
  neq?: unknown;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<unknown> | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
};

/** Filters an optional relation to initiatives. Use null to test whether the relation is set, or supply property conditions to filter the related object. */
export type NullableInitiativeFilter = {
  /** Not supported. Initiative activity is not stored on the server, so filters that set this field are rejected. */
  activityType?: StringComparator | null | undefined;
  /** Conditions on this initiative’s parent initiatives and their ancestors. For example, some: { id: { eq: ID } } finds descendants of the specified initiative. */
  ancestors?: InitiativeCollectionFilter | null | undefined;
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<NullableInitiativeFilter> | null | undefined;
  /** Comparator for the initiative canceled at date. */
  canceledAt?: NullableDateComparator | null | undefined;
  /** Comparator for the initiative completed at date. */
  completedAt?: NullableDateComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the initiative creator must satisfy. */
  creator?: NullableUserFilter | null | undefined;
  /** Comparator for the initiative's custom identifier. */
  customIdentifier?: NullableStringComparator | null | undefined;
  /** Comparator for the initiative health: onTrack, atRisk, offTrack */
  health?: StringComparator | null | undefined;
  /** The initiative’s health after accounting for the age of its latest update and its reminder schedule. Accepts onTrack, atRisk, offTrack, outdated, or noUpdate. */
  healthWithAge?: StringComparator | null | undefined;
  /** Comparator for the identifier. */
  id?: EntityIdentifierIdComparator | null | undefined;
  /** Conditions on updates published directly to this initiative. Updates on sub-initiatives are not included in this collection. */
  initiativeUpdates?: InitiativeUpdatesCollectionFilter | null | undefined;
  /** Filters that the initiative labels must satisfy. */
  labels?: InitiativeLabelCollectionFilter | null | undefined;
  /** Conditions on the initiative’s own lead team. Use { null: true } to find workspace-level initiatives. */
  leadTeam?: NullableTeamFilter | null | undefined;
  /** Comparator for the initiative name. */
  name?: StringComparator | null | undefined;
  /** True matches a missing relation; false requires a relation to be set. A direct null: true condition takes precedence over other property conditions in this filter. */
  null?: boolean | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<NullableInitiativeFilter> | null | undefined;
  /** Filters that the initiative owner must satisfy. */
  owner?: NullableUserFilter | null | undefined;
  /** Comparator for the initiative priority. */
  priority?: NullableNumberComparator | null | undefined;
  /** Conditions on distinct accessible projects linked to this initiative or its sub-initiatives. A project linked through several sub-initiatives is counted once. */
  projects?: ProjectCollectionFilter | null | undefined;
  /** Comparator for the initiative's name and summary. */
  searchableContent?: ContentComparator | null | undefined;
  /** Comparator for the initiative slug ID. */
  slugId?: StringComparator | null | undefined;
  /** Comparator for the initiative started at date. */
  startedAt?: NullableDateComparator | null | undefined;
  /** Comparator for the initiative status: Proposed, Planned, Active, Completed, Canceled */
  status?: StringComparator | null | undefined;
  /** Comparator for the initiative target date. */
  targetDate?: NullableDateComparator | null | undefined;
  /** Conditions on teams contributing through projects or lead-team associations. When team initiatives are available, this also accounts for sub-initiative projects and lead teams in the initiative hierarchy. Use leadTeam to filter only the initiative’s own lead team. */
  teams?: TeamCollectionFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters an optional relation to initiative updates. Use null to test whether the relation is set, or supply property conditions to filter the related object. */
export type NullableInitiativeUpdateFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<NullableInitiativeUpdateFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Filters that the initiative update initiative must satisfy. */
  initiative?: InitiativeFilter | null | undefined;
  /** True matches a missing relation; false requires a relation to be set. A direct null: true condition takes precedence over other property conditions in this filter. */
  null?: boolean | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<NullableInitiativeUpdateFilter> | null | undefined;
  /** Filters that the initiative updates reactions must satisfy. */
  reactions?: ReactionCollectionFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Filters that the initiative update creator must satisfy. */
  user?: UserFilter | null | undefined;
};

/** Conditions on an optional issue relation. Use null to test whether the relation is set, or supply issue fields to filter the related record. Combine conditions with `and` or `or`. */
export type NullableIssueFilter = {
  /** Comparator for the issue's accumulatedStateUpdatedAt date. */
  accumulatedStateUpdatedAt?: NullableDateComparator | null | undefined;
  /** Filters that the issue's activities must satisfy. */
  activity?: ActivityCollectionFilter | null | undefined;
  /** Conditions on when the issue joined its current cycle. Changing cycles resets this time; removing the cycle clears it. */
  addedToCycleAt?: NullableDateComparator | null | undefined;
  /** Conditions on when the issue joined its cycle. before includes the cycle’s first 24 hours; during covers the remaining time before closure, and after covers times at or after closure. */
  addedToCyclePeriod?: CyclePeriodComparator | null | undefined;
  /** Conditions on when the issue joined its current project. Changing projects resets this time; removing the project clears it. Issues added to a project before this time was recorded have none. */
  addedToProjectAt?: NullableDateComparator | null | undefined;
  /** Compares the elapsed time from creation to the start of the query's database transaction. The duration is null for completed or canceled issues. Accepts ISO 8601 durations or milliseconds. */
  ageTime?: NullableDurationComparator | null | undefined;
  /** Conditions that the issue must all match. These are combined with the other fields in this filter. */
  and?: Array<NullableIssueFilter> | null | undefined;
  /** Conditions on when the issue was archived. Also set includeArchived on the query; a filter alone does not include records excluded by the query’s archive setting. */
  archivedAt?: NullableDateComparator | null | undefined;
  /** Conditions on the assigned user. For example, null: true finds unassigned issues, while id: { eq: "user-uuid" } selects one assignee. */
  assignee?: NullableUserFilter | null | undefined;
  /** Conditions on the issue’s external links. For example, some with a URL or sourceType condition finds issues with at least one matching attachment. */
  attachments?: AttachmentCollectionFilter | null | undefined;
  /** Conditions on when the issue was automatically archived. Include archived issues in the query to find them; restoring an issue clears this value. */
  autoArchivedAt?: NullableDateComparator | null | undefined;
  /** Conditions on when the issue was automatically closed after inactivity. The value is cleared when its status changes. */
  autoClosedAt?: NullableDateComparator | null | undefined;
  /** Conditions on when the issue entered a canceled or duplicate status. The value is cleared when the issue leaves those status types. */
  canceledAt?: NullableDateComparator | null | undefined;
  /** Conditions on direct sub-issues. Use some for a matching child, every for all children, or length to count them. This does not search all descendants recursively. */
  children?: IssueCollectionFilter | null | undefined;
  /** Conditions on comments linked directly to the issue, including replies. Inline comments on the issue description are linked through documentContent and are not included by this filter. */
  comments?: CommentCollectionFilter | null | undefined;
  /** Conditions on the recorded completion time. Use null: false to require a completion time, or a date range to find issues completed during that period. */
  completedAt?: NullableDateComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the issues creator must satisfy. */
  creator?: NullableUserFilter | null | undefined;
  /** Conditions on the number of distinct customers with active requests linked to the issue. Requests without a customer record each count separately. Supply one comparison; to apply a range, put separate customerCount conditions in and. */
  customerCount?: NumberComparator | null | undefined;
  /** Conditions on the number of distinct customers with active, important requests linked to the issue. Important requests without a customer record each count separately. Supply one comparison; to apply a range, put separate customerImportantCount conditions in and. */
  customerImportantCount?: NumberComparator | null | undefined;
  /** Conditions on the assigned cycle. Use null: true for issues without a cycle or whose team has cycles disabled. Use null: false to require an assigned cycle on a team with cycles enabled. Other cycle comparisons do not require cycles to be enabled. */
  cycle?: NullableCycleFilter | null | undefined;
  /** Compares the elapsed time from work starting to completion. The duration is null if either timestamp is missing. Accepts ISO 8601 durations or milliseconds. */
  cycleTime?: NullableDurationComparator | null | undefined;
  /** Filters that the issue's delegated agent must satisfy. */
  delegate?: NullableUserFilter | null | undefined;
  /** Conditions on the issue’s stored description text. Use null to find issues without a stored description, or text comparisons to match its contents. */
  description?: NullableStringComparator | null | undefined;
  /** Conditions on the due date, without a time of day. Use null: true for issues without a due date. */
  dueDate?: NullableTimelessDateComparator | null | undefined;
  /** Conditions on the stored numeric estimate in the team’s scale. Use null to find unestimated issues; zero is a separate, explicit estimate. */
  estimate?: EstimateComparator | null | undefined;
  /** Comparator for filtering issues bucketed as having active agent sessions, no closed agent pull requests, and no merged agent pull requests. */
  hasActiveAgentSessions?: RelationExistsComparator | null | undefined;
  /** Whether another issue blocks this issue, with both issues still open. A link with a closed issue counts under hasRelatedRelations instead. */
  hasBlockedByRelations?: RelationExistsComparator | null | undefined;
  /** Whether this issue blocks another issue, with both issues still open. A link with a closed issue counts under hasRelatedRelations instead. */
  hasBlockingRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues bucketed as having all agent sessions dismissed or closed, and no merged agent pull requests. */
  hasDismissedAgentSessions?: RelationExistsComparator | null | undefined;
  /** Whether other issues have been marked as duplicates of this issue. This checks incoming duplicate links, not whether this issue is itself a duplicate. */
  hasDuplicateRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues bucketed as having an errored agent session, no active sessions, and no merged agent pull requests. */
  hasErroredAgentSessions?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have agent-session-linked pull requests that were merged. */
  hasMergedAgentPullRequests?: RelationExistsComparator | null | undefined;
  /** Whether the issue has a related link in either direction. Blocking links also count as related when either issue is closed; open blocking relationships are covered by hasBlockingRelations and hasBlockedByRelations. */
  hasRelatedRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have been shared with users outside of the team. */
  hasSharedUsers?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested assignees. */
  hasSuggestedAssignees?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested labels. */
  hasSuggestedLabels?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested projects. */
  hasSuggestedProjects?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested related issues. */
  hasSuggestedRelatedIssues?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested similar issues. */
  hasSuggestedSimilarIssues?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering issues which have suggested teams. */
  hasSuggestedTeams?: RelationExistsComparator | null | undefined;
  /** Matches the issue UUID or human-readable identifier, such as ENG-123. Use number with a team filter when matching only the numeric portion. */
  id?: IssueIdComparator | null | undefined;
  /** Conditions on assigned labels. Use some for at least one matching label, every to constrain all labels, or length: { eq: 0 } for unlabeled issues. Separate some conditions in and can require different labels on the same issue. */
  labels?: IssueLabelCollectionFilter | null | undefined;
  /** Filters that the last applied template must satisfy. */
  lastAppliedTemplate?: NullableTemplateFilter | null | undefined;
  /** Compares the elapsed time from creation to completion. The duration is null for issues without a completion time. Accepts ISO 8601 durations or milliseconds. */
  leadTime?: NullableDurationComparator | null | undefined;
  /** Conditions on customer requests linked to the issue. Use some to require a matching request or length to count linked requests. */
  needs?: CustomerNeedCollectionFilter | null | undefined;
  /** Use true to match an unset issue relation, or false to require it to be set. Omit this field when you only want to test the related record’s properties. */
  null?: boolean | null | undefined;
  /** Matches the issue number within its team. Numbers are not unique across teams, so combine this with team when looking for a specific issue. */
  number?: NumberComparator | null | undefined;
  /** Alternative conditions; the issue must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<NullableIssueFilter> | null | undefined;
  /** Conditions on the immediate parent issue. Use null: true to find top-level issues, or an ID condition to find direct sub-issues of one parent. */
  parent?: NullableIssueFilter | null | undefined;
  /** Conditions on the numeric priority: 0 = No priority, 1 = Urgent, 2 = High, 3 = Medium, 4 = Low. Lower nonzero values mean higher priority. */
  priority?: NullableNumberComparator | null | undefined;
  /** Conditions on the assigned project. Use null: true for issues without a project; otherwise the project must match the supplied conditions. */
  project?: NullableProjectFilter | null | undefined;
  /** Filters that the issues project milestone must satisfy. */
  projectMilestone?: NullableProjectMilestoneFilter | null | undefined;
  /** Conditions on emoji reactions added directly to the issue. Reactions on its comments are filtered through comments.reactions. */
  reactions?: ReactionCollectionFilter | null | undefined;
  /** [ALPHA] Filters that the recurring issue template must satisfy. */
  recurringIssueTemplate?: NullableTemplateFilter | null | undefined;
  /** Conditions on releases linked to the issue. An issue can belong to several releases; use some to require a matching release or length to count them. */
  releases?: ReleaseCollectionFilter | null | undefined;
  /** Comparator for the issues content. */
  searchableContent?: ContentComparator | null | undefined;
  /** Filters that users the issue has been shared with must satisfy. */
  sharedWith?: UserCollectionFilter | null | undefined;
  /** Conditions on the SLA deadline. A deadline before now does not by itself mean the SLA was missed; use slaStatus to distinguish unfinished breaches from completed outcomes. */
  slaBreachesAt?: NullableDateComparator | null | undefined;
  /** Conditions on the current SLA risk or outcome. Use null: true for issues without an SLA status, including canceled issues and issues without an SLA. */
  slaStatus?: SlaStatusComparator | null | undefined;
  /** Filters that the issues snoozer must satisfy. */
  snoozedBy?: NullableUserFilter | null | undefined;
  /** Conditions on when the issue’s triage snooze ends. Use null: true for issues without a recorded snooze time. */
  snoozedUntilAt?: NullableDateComparator | null | undefined;
  /** Filters that the source must satisfy. */
  sourceMetadata?: SourceMetadataComparator | null | undefined;
  /** Conditions on when work started. Use null: true for issues with no recorded start time; moving back to triage, backlog, or an unstarted status clears it. */
  startedAt?: NullableDateComparator | null | undefined;
  /** Conditions on the issue’s current status. Filter by type, such as started or completed, to match the same workflow category across teams with different status names and IDs. */
  state?: WorkflowStateFilter | null | undefined;
  /** Filters that issue subscribers must satisfy. */
  subscribers?: UserCollectionFilter | null | undefined;
  /** Filters that the issue's suggestions must satisfy. */
  suggestions?: IssueSuggestionCollectionFilter | null | undefined;
  /** Filters that the issues team must satisfy. */
  team?: TeamFilter | null | undefined;
  /** Conditions on the issue title. This does not search descriptions or comments. */
  title?: StringComparator | null | undefined;
  /** Compares the elapsed time from entering triage to leaving triage. The duration is null if either timestamp is missing. Accepts ISO 8601 durations or milliseconds. */
  triageTime?: NullableDurationComparator | null | undefined;
  /** Conditions on when the issue last left triage. The value is unset before triage is completed and after re-entering triage. */
  triagedAt?: NullableDateComparator | null | undefined;
  /** Conditions on the team whose triage the issue last left. It stays set when the issue later moves to another team. Use null: true for issues without a recorded team, including issues triaged before the team was recorded. */
  triagedFromTeam?: NullableTeamFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Compares optional numbers by equality, list membership, or range, with values between -2147483648 and 2147483647. Supplied conditions are combined with AND. Use `{ null: true }` for missing values or `{ null: false }` to require a value. `nin` includes missing values; `neq` and range comparisons do not. */
export type NullableNumberComparator = {
  /** Matches the given value. */
  eq?: number | null | undefined;
  /** Matches values greater than the given value. */
  gt?: number | null | undefined;
  /** Matches values greater than or equal to the given value. */
  gte?: number | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<number> | null | undefined;
  /** Matches values less than the given value. */
  lt?: number | null | undefined;
  /** Matches values less than or equal to the given value. */
  lte?: number | null | undefined;
  /** Excludes the given value. */
  neq?: number | null | undefined;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<number> | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
};

/** Filters an optional relation to projects. Use null to test whether the relation is set, or supply property conditions to filter the related object. */
export type NullableProjectFilter = {
  /** Conditions on the project’s associated teams that you can access. This can match any associated team, not just the lead team. */
  accessibleTeams?: TeamCollectionFilter | null | undefined;
  /** [ALPHA] Comparator for the project activity type: buzzin, active, some, none */
  activityType?: StringComparator | null | undefined;
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<NullableProjectFilter> | null | undefined;
  /** Comparator for the project cancelation date. */
  canceledAt?: NullableDateComparator | null | undefined;
  /** Comparator for the project completion date. */
  completedAt?: NullableDateComparator | null | undefined;
  /** Conditions on milestones with at least one unarchived issue and no open, non-triage issues. Canceled and completed issues do not keep a milestone open. */
  completedProjectMilestones?: ProjectMilestoneCollectionFilter | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the projects creator must satisfy. */
  creator?: UserFilter | null | undefined;
  /** Comparator for the project's custom identifier. */
  customIdentifier?: NullableStringComparator | null | undefined;
  /** The number of distinct customers with unarchived needs associated with this project. Several needs from the same customer count once. */
  customerCount?: NumberComparator | null | undefined;
  /** The number of distinct customers with unarchived needs associated with this project and priority of at least 1. Several qualifying needs from one customer count once. */
  customerImportantCount?: NumberComparator | null | undefined;
  /** Comparator for filtering projects which are blocked. */
  hasBlockedByRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering projects which are blocking. */
  hasBlockingRelations?: RelationExistsComparator | null | undefined;
  /** [Deprecated] Comparator for filtering projects which this is depended on by. */
  hasDependedOnByRelations?: RelationExistsComparator | null | undefined;
  /** [Deprecated]Comparator for filtering projects which this depends on. */
  hasDependsOnRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering projects with relations. */
  hasRelatedRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering projects with violated dependencies. */
  hasViolatedRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for the project health: onTrack, atRisk, offTrack */
  health?: StringComparator | null | undefined;
  /** The project’s health after accounting for the age of its latest update and its reminder schedule. Accepts onTrack, atRisk, offTrack, outdated, or noUpdate. */
  healthWithAge?: StringComparator | null | undefined;
  /** Comparator for the identifier. */
  id?: EntityIdentifierIdComparator | null | undefined;
  /** Filters that the projects initiatives must satisfy. */
  initiatives?: InitiativeCollectionFilter | null | undefined;
  /** Filters that the projects issues must satisfy. */
  issues?: IssueCollectionFilter | null | undefined;
  /** Filters that project labels must satisfy. */
  labels?: ProjectLabelCollectionFilter | null | undefined;
  /** Filters that the last applied template must satisfy. */
  lastAppliedTemplate?: NullableTemplateFilter | null | undefined;
  /** Filters that the projects lead must satisfy. */
  lead?: NullableUserFilter | null | undefined;
  /** [ALPHA] Filters that the project's lead team must satisfy. */
  leadTeam?: NullableTeamFilter | null | undefined;
  /** Filters that the projects members must satisfy. */
  members?: UserCollectionFilter | null | undefined;
  /** Comparator for the project name. */
  name?: StringComparator | null | undefined;
  /** Filters that the project's customer needs must satisfy. */
  needs?: CustomerNeedCollectionFilter | null | undefined;
  /** Filters that the project's next milestone must satisfy. */
  nextProjectMilestone?: ProjectMilestoneFilter | null | undefined;
  /** True matches a missing relation; false requires a relation to be set. A direct null: true condition takes precedence over other property conditions in this filter. */
  null?: boolean | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<NullableProjectFilter> | null | undefined;
  /** The project priority: 0 for no priority, 1 for Urgent, 2 for High, 3 for Medium, or 4 for Low. */
  priority?: NullableNumberComparator | null | undefined;
  /** Filters that the project's milestones must satisfy. */
  projectMilestones?: ProjectMilestoneCollectionFilter | null | undefined;
  /** Conditions on updates published directly to this project. Use some to find a matching update or length to test whether updates exist. */
  projectUpdates?: ProjectUpdatesCollectionFilter | null | undefined;
  /** Filters that the projects roadmaps must satisfy. */
  roadmaps?: RoadmapCollectionFilter | null | undefined;
  /** Comparator for the project's content. */
  searchableContent?: ContentComparator | null | undefined;
  /** Comparator for the project slug ID. */
  slugId?: StringComparator | null | undefined;
  /** Comparator for the project start date. */
  startDate?: NullableDateComparator | null | undefined;
  /** Comparator for the project started date (when it was moved to an "In Progress" status). */
  startedAt?: NullableDateComparator | null | undefined;
  /** [DEPRECATED] Comparator for the project state. */
  state?: StringComparator | null | undefined;
  /** Filters that the project status must satisfy. */
  status?: ProjectStatusFilter | null | undefined;
  /** Comparator for the project target date. */
  targetDate?: NullableDateComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters an optional relation to project milestones. Use null to test whether the relation is set, or supply property conditions to filter the related object. */
export type NullableProjectMilestoneFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<NullableProjectMilestoneFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the project milestone name. */
  name?: NullableStringComparator | null | undefined;
  /** True matches a missing relation; false requires a relation to be set. A direct null: true condition takes precedence over other property conditions in this filter. */
  null?: boolean | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<NullableProjectMilestoneFilter> | null | undefined;
  /** Filters that the project milestone's project must satisfy. */
  project?: NullableProjectFilter | null | undefined;
  /** Comparator for the project milestone target date. */
  targetDate?: NullableDateComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters an optional relation to project updates. Use null to test whether the relation is set, or supply property conditions to filter the related object. */
export type NullableProjectUpdateFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<NullableProjectUpdateFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** True matches a missing relation; false requires a relation to be set. A direct null: true condition takes precedence over other property conditions in this filter. */
  null?: boolean | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<NullableProjectUpdateFilter> | null | undefined;
  /** Filters that the project update project must satisfy. */
  project?: ProjectFilter | null | undefined;
  /** Filters that the project updates reactions must satisfy. */
  reactions?: ReactionCollectionFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Filters that the project update creator must satisfy. */
  user?: UserFilter | null | undefined;
};

/** Compares optional text, with all supplied conditions combined with AND. Text is literal and case-sensitive unless the operator says otherwise. Use `{ null: true }` for missing values; an empty string is a set value. `nin` includes missing values, while other exclusions do not. Prefix, suffix, substring, and case-insensitive operators ignore empty strings. */
export type NullableStringComparator = {
  /** Matches strings containing this text. Case-sensitive. */
  contains?: string | null | undefined;
  /** Matches strings containing this text, ignoring case. */
  containsIgnoreCase?: string | null | undefined;
  /** Matches strings containing this text, ignoring case and accents. */
  containsIgnoreCaseAndAccent?: string | null | undefined;
  /** Matches strings ending with this text. Case-sensitive. */
  endsWith?: string | null | undefined;
  /** Matches the given value. */
  eq?: string | null | undefined;
  /** Matches the full string, ignoring case. */
  eqIgnoreCase?: string | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<string> | null | undefined;
  /** Excludes the given value. */
  neq?: string | null | undefined;
  /** Excludes the full string, ignoring case. */
  neqIgnoreCase?: string | null | undefined;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<string> | null | undefined;
  /** Excludes strings containing this text. Case-sensitive. */
  notContains?: string | null | undefined;
  /** Excludes strings containing this text, ignoring case. */
  notContainsIgnoreCase?: string | null | undefined;
  /** Excludes strings ending with this text. Case-sensitive. */
  notEndsWith?: string | null | undefined;
  /** Excludes strings starting with this text. Case-sensitive. */
  notStartsWith?: string | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
  /** Matches strings starting with this text, with case preserved. */
  startsWith?: string | null | undefined;
  /** Matches strings starting with this text, ignoring case. */
  startsWithIgnoreCase?: string | null | undefined;
};

/** Filters an optional relation to teams. Use null to test whether the relation is set, or supply property conditions to filter the related object. */
export type NullableTeamFilter = {
  /** Conditions on the parent team and all teams above it in the hierarchy. The team itself is excluded. */
  ancestors?: TeamCollectionFilter | null | undefined;
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<NullableTeamFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the team description. */
  description?: NullableStringComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Filters that the team's issues must satisfy. */
  issues?: IssueCollectionFilter | null | undefined;
  /** The team key used as the prefix of its issue identifiers, such as ENG in ENG-123. */
  key?: StringComparator | null | undefined;
  /** Filters that the team's members must satisfy. */
  members?: UserCollectionFilter | null | undefined;
  /** Comparator for the team name. */
  name?: StringComparator | null | undefined;
  /** True matches a missing relation; false requires a relation to be set. A direct null: true condition takes precedence over other property conditions in this filter. */
  null?: boolean | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<NullableTeamFilter> | null | undefined;
  /** Conditions on users who own this team. Team ownership is separate from the workspace owner role. */
  owners?: UserCollectionFilter | null | undefined;
  /** Conditions on the immediate parent team. Use { null: true } to find top-level teams. */
  parent?: NullableTeamFilter | null | undefined;
  /** [DEPRECATED] Comparator for the team privacy. */
  private?: BooleanComparator | null | undefined;
  /** Conditions on release pipelines associated with the team. To combine tests, put each in a separate and entry: at one level, and takes precedence over or, then length, then every, then some or direct properties. */
  releasePipelines?: ReleasePipelineCollectionFilter | null | undefined;
  /** Filters that the private team forming this team's visibility boundary must satisfy. Only relevant for non-public teams. */
  restrictedBy?: NullableTeamFilter | null | undefined;
  /** The time the team was retired. Use { null: true } for teams that are not retired; retirement is separate from archiving for deletion. */
  retiredAt?: NullableDateComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Filters that the team's members must satisfy. Alias of `members` matching the filter shape produced by the app; prefer `members`. */
  users?: UserCollectionFilter | null | undefined;
  /** Comparator for the team visibility. */
  visibility?: TeamVisibilityComparator | null | undefined;
};

/** Conditions on an optional template relation. Use null to test whether the relation is set, or supply template fields to filter the related record. Combine conditions with `and` or `or`. */
export type NullableTemplateFilter = {
  /** Conditions that the template must all match. These are combined with the other fields in this filter. */
  and?: Array<NullableTemplateFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Conditions on the UUID of the template inherited from a parent team. This matches the immediate source template. */
  inheritedFromId?: IdComparator | null | undefined;
  /** Conditions on the template’s name, not the titles of resources created from it. */
  name?: StringComparator | null | undefined;
  /** Use true to match an unset template relation, or false to require it to be set. Omit this field when you only want to test the related record’s properties. */
  null?: boolean | null | undefined;
  /** Alternative conditions; the template must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<NullableTemplateFilter> | null | undefined;
  /** Conditions on the team that owns the template. Use null: true for templates without a team, including workspace and pipeline-scoped release-note templates. */
  team?: NullableTeamFilter | null | undefined;
  /** Conditions on the template’s type, such as issue, project, or document. This selects what the template creates, not the scope where the template is available. */
  type?: StringComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Compares optional calendar dates using YYYY-MM-DD strings or durations relative to the day the filter runs, such as `-P7D`. All supplied conditions must match. Use `{ null: true }` for missing dates; `nin` also includes missing values, while `neq` and range comparisons do not. */
export type NullableTimelessDateComparator = {
  /** Matches the given value. */
  eq?: unknown;
  /** Matches values greater than the given value. */
  gt?: unknown;
  /** Matches values greater than or equal to the given value. */
  gte?: unknown;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<unknown> | null | undefined;
  /** Matches values less than the given value. */
  lt?: unknown;
  /** Matches values less than or equal to the given value. */
  lte?: unknown;
  /** Excludes the given value. */
  neq?: unknown;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<unknown> | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
  /** Timezone for calendar dates. Saved views use one timezone for all date filters. */
  timezone?: string | null | undefined;
  /** Matches today's calendar day, or its complement when false. Uses timezone, defaulting to UTC. */
  today?: boolean | null | undefined;
};

/** Filters an optional relation to users. Use null to test whether the relation is set, or supply property conditions to filter the related object. */
export type NullableUserFilter = {
  /** Whether the user is active in the workspace. This is account membership state, not whether the user is currently online. */
  active?: BooleanComparator | null | undefined;
  /** Whether the user has the workspace admin role. Workspace owners have a separate role; use owner to test for them. */
  admin?: BooleanComparator | null | undefined;
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<NullableUserFilter> | null | undefined;
  /** Whether the user represents an installed application rather than a person. */
  app?: BooleanComparator | null | undefined;
  /** Conditions on issues assigned to the user. Use some to find a user with a matching issue, or length to test the number of assigned issues. */
  assignedIssues?: IssueCollectionFilter | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the user's display name. */
  displayName?: StringComparator | null | undefined;
  /** Comparator for the user's email. */
  email?: StringComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the user's invited status. */
  invited?: BooleanComparator | null | undefined;
  /** Comparator for the user's invited status. */
  isInvited?: BooleanComparator | null | undefined;
  /** Use { eq: true } for the authenticated user or { eq: false } for other users. The value is a BooleanComparator, not a bare boolean. */
  isMe?: BooleanComparator | null | undefined;
  /** Comparator for the user's name. */
  name?: StringComparator | null | undefined;
  /** True matches a missing relation; false requires a relation to be set. A direct null: true condition takes precedence over other property conditions in this filter. */
  null?: boolean | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<NullableUserFilter> | null | undefined;
  /** Whether the user has the workspace owner role. This does not test ownership of a team. */
  owner?: BooleanComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Compares numbers by equality, list membership, or range. Values must be between -2147483648 and 2147483647; fields representing counts may require integers. For a numeric field, combine bounds such as `{ gte: 1, lt: 5 }` to include 1 through values below 5. Collection aggregates may accept only one comparison; see the aggregate field's description. */
export type NumberComparator = {
  /** Matches the given value. */
  eq?: number | null | undefined;
  /** Matches values greater than the given value. */
  gt?: number | null | undefined;
  /** Matches values greater than or equal to the given value. */
  gte?: number | null | undefined;
  /** Values to include in the match. For scalar comparisons, matches any listed value. An empty list matches nothing. */
  in?: Array<number> | null | undefined;
  /** Matches values less than the given value. */
  lt?: number | null | undefined;
  /** Matches values less than or equal to the given value. */
  lte?: number | null | undefined;
  /** Excludes the given value. */
  neq?: number | null | undefined;
  /** Values to exclude from the match. For scalar comparisons, an empty list adds no restriction. */
  nin?: Array<number> | null | undefined;
};

/** Filters a related collection of projects. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type ProjectCollectionFilter = {
  /** Conditions on the project’s associated teams that you can access. This can match any associated team, not just the lead team. */
  accessibleTeams?: TeamCollectionFilter | null | undefined;
  /** [ALPHA] Comparator for the project activity type: buzzin, active, some, none */
  activityType?: StringComparator | null | undefined;
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<ProjectCollectionFilter> | null | undefined;
  /** Comparator for the project cancelation date. */
  canceledAt?: NullableDateComparator | null | undefined;
  /** Comparator for the project completion date. */
  completedAt?: NullableDateComparator | null | undefined;
  /** Conditions on milestones with at least one unarchived issue and no open, non-triage issues. Canceled and completed issues do not keep a milestone open. */
  completedProjectMilestones?: ProjectMilestoneCollectionFilter | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the projects creator must satisfy. */
  creator?: UserFilter | null | undefined;
  /** Comparator for the project's custom identifier. */
  customIdentifier?: NullableStringComparator | null | undefined;
  /** The number of distinct customers with unarchived needs associated with this project. Several needs from the same customer count once. */
  customerCount?: NumberComparator | null | undefined;
  /** The number of distinct customers with unarchived needs associated with this project and priority of at least 1. Several qualifying needs from one customer count once. */
  customerImportantCount?: NumberComparator | null | undefined;
  /** Filters that needs to be matched by all projects. */
  every?: ProjectFilter | null | undefined;
  /** Comparator for filtering projects which are blocked. */
  hasBlockedByRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering projects which are blocking. */
  hasBlockingRelations?: RelationExistsComparator | null | undefined;
  /** [Deprecated] Comparator for filtering projects which this is depended on by. */
  hasDependedOnByRelations?: RelationExistsComparator | null | undefined;
  /** [Deprecated]Comparator for filtering projects which this depends on. */
  hasDependsOnRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering projects with relations. */
  hasRelatedRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering projects with violated dependencies. */
  hasViolatedRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for the project health: onTrack, atRisk, offTrack */
  health?: StringComparator | null | undefined;
  /** The project’s health after accounting for the age of its latest update and its reminder schedule. Accepts onTrack, atRisk, offTrack, outdated, or noUpdate. */
  healthWithAge?: StringComparator | null | undefined;
  /** Comparator for the identifier. */
  id?: EntityIdentifierIdComparator | null | undefined;
  /** Filters that the projects initiatives must satisfy. */
  initiatives?: InitiativeCollectionFilter | null | undefined;
  /** Filters that the projects issues must satisfy. */
  issues?: IssueCollectionFilter | null | undefined;
  /** Filters that project labels must satisfy. */
  labels?: ProjectLabelCollectionFilter | null | undefined;
  /** Filters that the last applied template must satisfy. */
  lastAppliedTemplate?: NullableTemplateFilter | null | undefined;
  /** Filters that the projects lead must satisfy. */
  lead?: NullableUserFilter | null | undefined;
  /** [ALPHA] Filters that the project's lead team must satisfy. */
  leadTeam?: NullableTeamFilter | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Filters that the projects members must satisfy. */
  members?: UserCollectionFilter | null | undefined;
  /** Comparator for the project name. */
  name?: StringComparator | null | undefined;
  /** Filters that the project's customer needs must satisfy. */
  needs?: CustomerNeedCollectionFilter | null | undefined;
  /** Filters that the project's next milestone must satisfy. */
  nextProjectMilestone?: ProjectMilestoneFilter | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<ProjectCollectionFilter> | null | undefined;
  /** The project priority: 0 for no priority, 1 for Urgent, 2 for High, 3 for Medium, or 4 for Low. */
  priority?: NullableNumberComparator | null | undefined;
  /** Filters that the project's milestones must satisfy. */
  projectMilestones?: ProjectMilestoneCollectionFilter | null | undefined;
  /** Conditions on updates published directly to this project. Use some to find a matching update or length to test whether updates exist. */
  projectUpdates?: ProjectUpdatesCollectionFilter | null | undefined;
  /** Filters that the projects roadmaps must satisfy. */
  roadmaps?: RoadmapCollectionFilter | null | undefined;
  /** Comparator for the project's content. */
  searchableContent?: ContentComparator | null | undefined;
  /** Comparator for the project slug ID. */
  slugId?: StringComparator | null | undefined;
  /** Filters that needs to be matched by some projects. */
  some?: ProjectFilter | null | undefined;
  /** Comparator for the project start date. */
  startDate?: NullableDateComparator | null | undefined;
  /** Comparator for the project started date (when it was moved to an "In Progress" status). */
  startedAt?: NullableDateComparator | null | undefined;
  /** [DEPRECATED] Comparator for the project state. */
  state?: StringComparator | null | undefined;
  /** Filters that the project status must satisfy. */
  status?: ProjectStatusFilter | null | undefined;
  /** Comparator for the project target date. */
  targetDate?: NullableDateComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters projects by status, health, dates, people, teams, milestones, dependencies, or customer needs. Supplied conditions must match together; use and and or to combine nested filters. */
export type ProjectFilter = {
  /** Conditions on the project’s associated teams that you can access. This can match any associated team, not just the lead team. */
  accessibleTeams?: TeamCollectionFilter | null | undefined;
  /** [ALPHA] Comparator for the project activity type: buzzin, active, some, none */
  activityType?: StringComparator | null | undefined;
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<ProjectFilter> | null | undefined;
  /** Comparator for the project cancelation date. */
  canceledAt?: NullableDateComparator | null | undefined;
  /** Comparator for the project completion date. */
  completedAt?: NullableDateComparator | null | undefined;
  /** Conditions on milestones with at least one unarchived issue and no open, non-triage issues. Canceled and completed issues do not keep a milestone open. */
  completedProjectMilestones?: ProjectMilestoneCollectionFilter | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the projects creator must satisfy. */
  creator?: UserFilter | null | undefined;
  /** Comparator for the project's custom identifier. */
  customIdentifier?: NullableStringComparator | null | undefined;
  /** The number of distinct customers with unarchived needs associated with this project. Several needs from the same customer count once. */
  customerCount?: NumberComparator | null | undefined;
  /** The number of distinct customers with unarchived needs associated with this project and priority of at least 1. Several qualifying needs from one customer count once. */
  customerImportantCount?: NumberComparator | null | undefined;
  /** Comparator for filtering projects which are blocked. */
  hasBlockedByRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering projects which are blocking. */
  hasBlockingRelations?: RelationExistsComparator | null | undefined;
  /** [Deprecated] Comparator for filtering projects which this is depended on by. */
  hasDependedOnByRelations?: RelationExistsComparator | null | undefined;
  /** [Deprecated]Comparator for filtering projects which this depends on. */
  hasDependsOnRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering projects with relations. */
  hasRelatedRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for filtering projects with violated dependencies. */
  hasViolatedRelations?: RelationExistsComparator | null | undefined;
  /** Comparator for the project health: onTrack, atRisk, offTrack */
  health?: StringComparator | null | undefined;
  /** The project’s health after accounting for the age of its latest update and its reminder schedule. Accepts onTrack, atRisk, offTrack, outdated, or noUpdate. */
  healthWithAge?: StringComparator | null | undefined;
  /** Comparator for the identifier. */
  id?: EntityIdentifierIdComparator | null | undefined;
  /** Filters that the projects initiatives must satisfy. */
  initiatives?: InitiativeCollectionFilter | null | undefined;
  /** Filters that the projects issues must satisfy. */
  issues?: IssueCollectionFilter | null | undefined;
  /** Filters that project labels must satisfy. */
  labels?: ProjectLabelCollectionFilter | null | undefined;
  /** Filters that the last applied template must satisfy. */
  lastAppliedTemplate?: NullableTemplateFilter | null | undefined;
  /** Filters that the projects lead must satisfy. */
  lead?: NullableUserFilter | null | undefined;
  /** [ALPHA] Filters that the project's lead team must satisfy. */
  leadTeam?: NullableTeamFilter | null | undefined;
  /** Filters that the projects members must satisfy. */
  members?: UserCollectionFilter | null | undefined;
  /** Comparator for the project name. */
  name?: StringComparator | null | undefined;
  /** Filters that the project's customer needs must satisfy. */
  needs?: CustomerNeedCollectionFilter | null | undefined;
  /** Filters that the project's next milestone must satisfy. */
  nextProjectMilestone?: ProjectMilestoneFilter | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<ProjectFilter> | null | undefined;
  /** The project priority: 0 for no priority, 1 for Urgent, 2 for High, 3 for Medium, or 4 for Low. */
  priority?: NullableNumberComparator | null | undefined;
  /** Filters that the project's milestones must satisfy. */
  projectMilestones?: ProjectMilestoneCollectionFilter | null | undefined;
  /** Conditions on updates published directly to this project. Use some to find a matching update or length to test whether updates exist. */
  projectUpdates?: ProjectUpdatesCollectionFilter | null | undefined;
  /** Filters that the projects roadmaps must satisfy. */
  roadmaps?: RoadmapCollectionFilter | null | undefined;
  /** Comparator for the project's content. */
  searchableContent?: ContentComparator | null | undefined;
  /** Comparator for the project slug ID. */
  slugId?: StringComparator | null | undefined;
  /** Comparator for the project start date. */
  startDate?: NullableDateComparator | null | undefined;
  /** Comparator for the project started date (when it was moved to an "In Progress" status). */
  startedAt?: NullableDateComparator | null | undefined;
  /** [DEPRECATED] Comparator for the project state. */
  state?: StringComparator | null | undefined;
  /** Filters that the project status must satisfy. */
  status?: ProjectStatusFilter | null | undefined;
  /** Comparator for the project target date. */
  targetDate?: NullableDateComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters a related collection of project labels. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type ProjectLabelCollectionFilter = {
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<ProjectLabelCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the project labels creator must satisfy. */
  creator?: NullableUserFilter | null | undefined;
  /** Filters that needs to be matched by all project labels. */
  every?: ProjectLabelFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for whether the label is a group label. */
  isGroup?: BooleanComparator | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Comparator for the name. */
  name?: StringComparator | null | undefined;
  /** True matches an unset label list, which is different from an empty list. Use length: { eq: 0 } to find projects without labels. */
  null?: boolean | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<ProjectLabelCollectionFilter> | null | undefined;
  /** Conditions on the label group containing this label. This filters group properties, such as its name, rather than the child label itself. */
  parent?: ProjectLabelFilter | null | undefined;
  /** Filters that needs to be matched by some project labels. */
  some?: ProjectLabelCollectionFilter | null | undefined;
  /** Filters that the project label's team must satisfy. Use `{ null: true }` to filter workspace-level labels. */
  team?: NullableTeamFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** A project label or label group to create. Omit teamId for a workspace label, or supply a team UUID to limit the label to that team and its inherited copies. Use parentId to place a label in a group; a group’s children must share its scope. */
export type ProjectLabelCreateInput = {
  /** Hex color, such as #EB5757. Defaults to the parent group's color, or #4EA7FC without a parent. Null is not accepted. */
  color?: string | null | undefined;
  /** Description of the label’s purpose, up to 255 characters. */
  description?: string | null | undefined;
  /** How children of a label group can be applied to a project. singleSelect allows one child; multiSelect allows several. Omission or null uses single-select behavior. This setting applies to groups. */
  groupType?: LabelGroupType | null | undefined;
  /** The identifier in UUID v4 format. If none is provided, the backend will generate one. */
  id?: string | null | undefined;
  /** Create a group to hold child labels. Groups cannot be applied directly. Defaults to false. */
  isGroup?: boolean | null | undefined;
  /** Label name, from 1 to 80 characters. Emoji are not allowed. */
  name: string;
  /** UUID of an existing label group. Groups cannot be nested inside other groups. */
  parentId?: string | null | undefined;
  /** Retirement time. Set to create a retired label; omit or pass null for an active label. */
  retiredAt?: unknown;
  /** The identifier of the team to scope the label to. If not given, the label is a workspace-level label available to all teams. */
  teamId?: string | null | undefined;
};

/** Filters project labels by name, creator, team, or parent label group. Supplied conditions must match together; use and and or to combine nested filters. */
export type ProjectLabelFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<ProjectLabelFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the project labels creator must satisfy. */
  creator?: NullableUserFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for whether the label is a group label. */
  isGroup?: BooleanComparator | null | undefined;
  /** Comparator for the name. */
  name?: StringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<ProjectLabelFilter> | null | undefined;
  /** Conditions on the label group containing this label. This filters group properties, such as its name, rather than the child label itself. */
  parent?: ProjectLabelFilter | null | undefined;
  /** Filters that the project label's team must satisfy. Use `{ null: true }` to filter workspace-level labels. */
  team?: NullableTeamFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters a related collection of project milestones. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type ProjectMilestoneCollectionFilter = {
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<ProjectMilestoneCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that needs to be matched by all milestones. */
  every?: ProjectMilestoneFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Comparator for the project milestone name. */
  name?: NullableStringComparator | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<ProjectMilestoneCollectionFilter> | null | undefined;
  /** Filters that the project milestone's project must satisfy. */
  project?: NullableProjectFilter | null | undefined;
  /** Filters that needs to be matched by some milestones. */
  some?: ProjectMilestoneFilter | null | undefined;
  /** Comparator for the project milestone target date. */
  targetDate?: NullableDateComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters project milestones by name, target date, or project. Supplied conditions must match together; use and and or to combine nested filters. */
export type ProjectMilestoneFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<ProjectMilestoneFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the project milestone name. */
  name?: NullableStringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<ProjectMilestoneFilter> | null | undefined;
  /** Filters that the project milestone's project must satisfy. */
  project?: NullableProjectFilter | null | undefined;
  /** Comparator for the project milestone target date. */
  targetDate?: NullableDateComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters project statuses by name, lifecycle type, team, or projects using the status. Supplied conditions must match together; use and and or to combine nested filters. */
export type ProjectStatusFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<ProjectStatusFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the project status description. */
  description?: StringComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the project status name. */
  name?: StringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<ProjectStatusFilter> | null | undefined;
  /** Comparator for the project status position. */
  position?: NumberComparator | null | undefined;
  /** Filters that the project status projects must satisfy. */
  projects?: ProjectCollectionFilter | null | undefined;
  /** Filters that the project status's team must satisfy. Use `{ null: true }` to filter workspace-level statuses. */
  team?: NullableTeamFilter | null | undefined;
  /** The lifecycle category: backlog, planned, started, paused, completed, or canceled. This is separate from the status name. */
  type?: StringComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** A type of project status. */
export type ProjectStatusType =
  | 'backlog'
  | 'canceled'
  | 'completed'
  | 'paused'
  | 'planned'
  | 'started';

/** Filters a related collection of project updates. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type ProjectUpdatesCollectionFilter = {
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<ProjectUpdatesCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that needs to be matched by all updates. */
  every?: ProjectUpdatesFilter | null | undefined;
  /** Comparator for the project update health. */
  health?: StringComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<ProjectUpdatesCollectionFilter> | null | undefined;
  /** Filters that needs to be matched by some updates. */
  some?: ProjectUpdatesFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters project updates by health, ID, or creation and update timestamps. Supplied conditions must match together; use and and or to combine nested filters. */
export type ProjectUpdatesFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<ProjectUpdatesFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the project update health. */
  health?: StringComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<ProjectUpdatesFilter> | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Conditions on a collection of reactions. Use some to require a matching item, every to check the whole collection, or length to check its size. Direct reaction fields act as some only when no and, or, some, every, or length clause is supplied. */
export type ReactionCollectionFilter = {
  /** Collection conditions that must all match. Different some branches can be satisfied by different reactions. */
  and?: Array<ReactionCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the custom Emoji record’s UUID. Standard Unicode emoji do not have a custom emoji ID. */
  customEmojiId?: IdComparator | null | undefined;
  /** Conditions on the normalized emoji name stored on the reaction, such as +1. Custom workspace emoji use their names. */
  emoji?: StringComparator | null | undefined;
  /** Requires at least one related reaction and requires every related reaction to match these conditions. Use length: { eq: 0 } to find an empty collection. */
  every?: ReactionFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Conditions on the total number of related reactions, independent of some or every. Use eq: 0 to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Alternative collection conditions; at least one must match. Other collection clauses at this level still apply. An empty list adds no condition. */
  or?: Array<ReactionCollectionFilter> | null | undefined;
  /** Requires at least one related reaction to match these conditions. An empty collection does not match. */
  some?: ReactionFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** The emoji and resource to react to as the current user. Supply exactly one target: an issue, comment, project update, or initiative update. Repeating the same emoji on the same resource returns your existing reaction. */
export type ReactionCreateInput = {
  /** UUID of the comment to react to. Supply exactly one target. */
  commentId?: string | null | undefined;
  /** A standard emoji name, alias, or Unicode emoji, or the name of a custom workspace emoji. Linear normalizes standard emoji to their canonical names; use the returned reaction.emoji when comparing stored reactions. */
  emoji: string;
  /** The identifier in UUID v4 format. If none is provided, the backend will generate one. */
  id?: string | null | undefined;
  /** UUID of the initiative update to react to. Supply exactly one target. */
  initiativeUpdateId?: string | null | undefined;
  /** The issue to associate the reaction with. Can be a UUID or issue identifier (e.g., 'LIN-123'). */
  issueId?: string | null | undefined;
  /** UUID of the project update to react to. Supply exactly one target. */
  projectUpdateId?: string | null | undefined;
};

/** Conditions used to select reactions. Supplied fields are combined with AND; use `or` to accept alternatives and `and` to group conditions. */
export type ReactionFilter = {
  /** Conditions that the reaction must all match. These are combined with the other fields in this filter. */
  and?: Array<ReactionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the custom Emoji record’s UUID. Standard Unicode emoji do not have a custom emoji ID. */
  customEmojiId?: IdComparator | null | undefined;
  /** Conditions on the normalized emoji name stored on the reaction, such as +1. Custom workspace emoji use their names. */
  emoji?: StringComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Alternative conditions; the reaction must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<ReactionFilter> | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Tests whether any related records exist. */
export type RelationExistsComparator = {
  /** True requires at least one related record; false requires none. */
  eq?: boolean | null | undefined;
  /** True requires no related records; false requires at least one. */
  neq?: boolean | null | undefined;
};

/** Filters a related collection of releases. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type ReleaseCollectionFilter = {
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<ReleaseCollectionFilter> | null | undefined;
  /** Comparator for the release completion date. */
  completedAt?: NullableDateComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that needs to be matched by all releases. */
  every?: ReleaseFilter | null | undefined;
  /** Comparator for whether the release is covered by any (non-archived) release note. Filter with `{ eq: false }` to retrieve releases that do not yet have release notes attached. */
  hasReleaseNotes?: BooleanComparator | null | undefined;
  /** Comparator for the identifier. */
  id?: IdComparator | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Comparator for the release name. */
  name?: StringComparator | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<ReleaseCollectionFilter> | null | undefined;
  /** Filters that the release's pipeline must satisfy. */
  pipeline?: ReleasePipelineFilter | null | undefined;
  /** Filters that needs to be matched by some releases. */
  some?: ReleaseFilter | null | undefined;
  /** Filters that the release's stage must satisfy. */
  stage?: ReleaseStageFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Comparator for the release version. */
  version?: StringComparator | null | undefined;
};

/** Filters releases by name, version, pipeline, stage, completion date, or release-note coverage. Supplied conditions must match together; use and and or to combine nested filters. */
export type ReleaseFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<ReleaseFilter> | null | undefined;
  /** Comparator for the release completion date. */
  completedAt?: NullableDateComparator | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for whether the release is covered by any (non-archived) release note. Filter with `{ eq: false }` to retrieve releases that do not yet have release notes attached. */
  hasReleaseNotes?: BooleanComparator | null | undefined;
  /** Comparator for the identifier. */
  id?: IdComparator | null | undefined;
  /** Comparator for the release name. */
  name?: StringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<ReleaseFilter> | null | undefined;
  /** Filters that the release's pipeline must satisfy. */
  pipeline?: ReleasePipelineFilter | null | undefined;
  /** Filters that the release's stage must satisfy. */
  stage?: ReleaseStageFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Comparator for the release version. */
  version?: StringComparator | null | undefined;
};

/** Filters pipelines related to a team. Use some or every to test pipeline properties, or length to test how many pipelines are associated. Combine separate tests as entries in and; at one level, and takes precedence over or, then length, then every, then some or direct properties. */
export type ReleasePipelineCollectionFilter = {
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<ReleasePipelineCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that needs to be matched by all release pipelines. */
  every?: ReleasePipelineFilter | null | undefined;
  /** Comparator for the identifier. */
  id?: IdComparator | null | undefined;
  /** Comparator for the pipeline production flag. */
  isProduction?: BooleanComparator | null | undefined;
  /** The number of pipelines associated with the team. Use { eq: 0 } for no pipelines. To combine this with other collection tests, place each test in a separate and entry. */
  length?: NumberComparator | null | undefined;
  /** Comparator for the pipeline name. */
  name?: StringComparator | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<ReleasePipelineCollectionFilter> | null | undefined;
  /** Filters that needs to be matched by some release pipelines. */
  some?: ReleasePipelineFilter | null | undefined;
  /** Filters that the release pipeline's teams must satisfy. */
  teams?: TeamCollectionFilter | null | undefined;
  /** Comparator for the pipeline type. */
  type?: ReleasePipelineTypeComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters release pipelines by name, production status, pipeline type, or teams. Supplied conditions must match together; use and and or to combine nested filters. */
export type ReleasePipelineFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<ReleasePipelineFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the identifier. */
  id?: IdComparator | null | undefined;
  /** Comparator for the pipeline production flag. */
  isProduction?: BooleanComparator | null | undefined;
  /** Comparator for the pipeline name. */
  name?: StringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<ReleasePipelineFilter> | null | undefined;
  /** Filters that the release pipeline's teams must satisfy. */
  teams?: TeamCollectionFilter | null | undefined;
  /** Comparator for the pipeline type. */
  type?: ReleasePipelineTypeComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** How a pipeline creates and manages releases. Continuous pipelines create completed releases and reuse matching version and commit SHA pairs on repeated syncs. Scheduled pipelines accumulate issues into a started release that is explicitly completed. */
export type ReleasePipelineType =
  | 'continuous'
  | 'scheduled';

/** Comparator for release pipeline type. */
export type ReleasePipelineTypeComparator = {
  /** Matches the given value. */
  eq?: ReleasePipelineType | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<ReleasePipelineType> | null | undefined;
  /** Excludes the given value. */
  neq?: ReleasePipelineType | null | undefined;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<ReleasePipelineType> | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
};

/** Filters release stages by name or lifecycle type. Supplied conditions must match together; use and and or to combine nested filters. */
export type ReleaseStageFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<ReleaseStageFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the identifier. */
  id?: IdComparator | null | undefined;
  /** Comparator for the stage name. */
  name?: StringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<ReleaseStageFilter> | null | undefined;
  /** Comparator for the stage type. */
  type?: ReleaseStageTypeComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** The type of a release stage, which determines the release's lifecycle state. Types include planned, started, completed, and canceled. Each pipeline must have at least one stage of each type, though only started stages may have multiple instances. */
export type ReleaseStageType =
  | 'canceled'
  | 'completed'
  | 'planned'
  | 'started';

/** Comparator for release stage type. */
export type ReleaseStageTypeComparator = {
  /** Matches the given value. */
  eq?: ReleaseStageType | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<ReleaseStageType> | null | undefined;
  /** Excludes the given value. */
  neq?: ReleaseStageType | null | undefined;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<ReleaseStageType> | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
};

/** Filters a related collection of legacy roadmaps. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type RoadmapCollectionFilter = {
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<RoadmapCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the roadmap creator must satisfy. */
  creator?: UserFilter | null | undefined;
  /** Filters that needs to be matched by all roadmaps. */
  every?: RoadmapFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Comparator for the roadmap name. */
  name?: StringComparator | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<RoadmapCollectionFilter> | null | undefined;
  /** Comparator for the roadmap slug ID. */
  slugId?: StringComparator | null | undefined;
  /** Filters that needs to be matched by some roadmaps. */
  some?: RoadmapFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters legacy roadmaps by name, slug, or creator. Supplied conditions must match together; use and and or to combine nested filters. */
export type RoadmapFilter = {
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<RoadmapFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that the roadmap creator must satisfy. */
  creator?: UserFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the roadmap name. */
  name?: StringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<RoadmapFilter> | null | undefined;
  /** Comparator for the roadmap slug ID. */
  slugId?: StringComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Which day count to use for SLA calculations. */
export type SlaDayCountType =
  | 'all'
  | 'onlyBusinessDays';

/** An issue's SLA risk or outcome. Canceled issues and issues without an SLA have no status. */
export type SlaStatus =
  /** The issue is unfinished and its SLA deadline has passed. */
  | 'Breached'
  /** The issue was completed before its SLA deadline. */
  | 'Completed'
  /** The issue was completed at or after its SLA deadline. */
  | 'Failed'
  /** The issue is unfinished and has reached its high-risk threshold. */
  | 'HighRisk'
  /** The issue is unfinished and has not reached a risk threshold. */
  | 'LowRisk'
  /** The issue is unfinished and has reached its medium-risk threshold. */
  | 'MediumRisk';

/** Conditions on an issue’s SLA state, such as whether it is at risk or has breached. Use the SlaStatus values rather than comparing the display text. */
export type SlaStatusComparator = {
  /** Matches the given value. */
  eq?: SlaStatus | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<SlaStatus> | null | undefined;
  /** Excludes the given value. */
  neq?: SlaStatus | null | undefined;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<SlaStatus> | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
};

/** Filters how an issue was created. Match an integration or intake service through `subType`, or a creating workflow through `workflowDefinitionId`. Supplied conditions are combined with AND. The `null` condition tests for an external integration or intake source, so API-created and workflow-created issues can match `{ null: true }`. */
export type SourceMetadataComparator = {
  /** Null constraint. When true, matches issues without an external source: issues with no source metadata and issues created through the API, an OAuth application, or a loop. When false, matches issues created by an integration or an intake source such as email. */
  null?: boolean | null | undefined;
  /** Filters the integration or intake service that created the issue, using its service identifier, such as `github` or `email`. */
  subType?: SubTypeComparator | null | undefined;
  /** Filters the workflow definition that created the issue. Use its UUID; this does not match workflows that only modified the issue later. */
  workflowDefinitionId?: WorkflowDefinitionIdComparator | null | undefined;
};

/** Filters an attachment's source using literal string comparisons. Matches its stored source type and, for API queries, the linked URL's domain or hostname. For example, a domain filter can match links even when no integration source type is stored. Matching is case-sensitive unless the operator says otherwise. */
export type SourceTypeComparator = {
  /** Matches strings containing this text. Case-sensitive. */
  contains?: string | null | undefined;
  /** Matches strings containing this text, ignoring case. */
  containsIgnoreCase?: string | null | undefined;
  /** Matches strings containing this text, ignoring case and accents. */
  containsIgnoreCaseAndAccent?: string | null | undefined;
  /** Matches strings ending with this text. Case-sensitive. */
  endsWith?: string | null | undefined;
  /** Matches the given value. */
  eq?: string | null | undefined;
  /** Matches the full string, ignoring case. */
  eqIgnoreCase?: string | null | undefined;
  /** Values to include in the match. For scalar comparisons, matches any listed value. An empty list matches nothing. */
  in?: Array<string> | null | undefined;
  /** Excludes the given value. */
  neq?: string | null | undefined;
  /** Excludes the full string, ignoring case. */
  neqIgnoreCase?: string | null | undefined;
  /** Values to exclude from the match. For scalar comparisons, an empty list adds no restriction. */
  nin?: Array<string> | null | undefined;
  /** Excludes strings containing this text. Case-sensitive. */
  notContains?: string | null | undefined;
  /** Excludes strings containing this text, ignoring case. */
  notContainsIgnoreCase?: string | null | undefined;
  /** Excludes strings ending with this text. Case-sensitive. */
  notEndsWith?: string | null | undefined;
  /** Excludes strings starting with this text. Case-sensitive. */
  notStartsWith?: string | null | undefined;
  /** Matches strings starting with this text, with case preserved. */
  startsWith?: string | null | undefined;
  /** Matches strings starting with this text, ignoring case. */
  startsWithIgnoreCase?: string | null | undefined;
};

/** Filters an array of strings by its length and contents. Combine `length` with either `some` or `every`; those two cannot be used together. Use `{ length: { eq: 0 } }` to find empty or missing arrays. See `StringItemComparator` for the set-based behavior of `in` and `nin`. */
export type StringArrayComparator = {
  /** Applies each string condition to every item. For example, `{ startsWith: "ENG" }` requires a nonempty array whose items all start with `ENG`. The `in` and `nin` operators compare whole sets of values. Cannot be combined with `some`. */
  every?: StringItemComparator | null | undefined;
  /** Compares the number of items using nonnegative integers. Empty and missing arrays both have length zero. This condition must match alongside any `some` or `every` condition. */
  length?: NumberComparator | null | undefined;
  /** Requires a matching item for each supplied string condition; different items may satisfy different conditions. For example, `{ eq: "ENG" }` requires an item equal to `ENG`. Use `nin` to exclude arrays containing any value from a list. Cannot be combined with `every`. */
  some?: StringItemComparator | null | undefined;
};

/** Compares text literally, with all supplied conditions combined with AND. Matching is case-sensitive unless the operator says otherwise; `%` and `_` are ordinary characters, not wildcards. Use `eq` to match a full string or `containsIgnoreCase` to find text anywhere in it. Prefix, suffix, substring, and case-insensitive operators ignore empty strings. */
export type StringComparator = {
  /** Matches strings containing this text. Case-sensitive. */
  contains?: string | null | undefined;
  /** Matches strings containing this text, ignoring case. */
  containsIgnoreCase?: string | null | undefined;
  /** Matches strings containing this text, ignoring case and accents. */
  containsIgnoreCaseAndAccent?: string | null | undefined;
  /** Matches strings ending with this text. Case-sensitive. */
  endsWith?: string | null | undefined;
  /** Matches the given value. */
  eq?: string | null | undefined;
  /** Matches the full string, ignoring case. */
  eqIgnoreCase?: string | null | undefined;
  /** Values to include in the match. For scalar comparisons, matches any listed value. An empty list matches nothing. */
  in?: Array<string> | null | undefined;
  /** Excludes the given value. */
  neq?: string | null | undefined;
  /** Excludes the full string, ignoring case. */
  neqIgnoreCase?: string | null | undefined;
  /** Values to exclude from the match. For scalar comparisons, an empty list adds no restriction. */
  nin?: Array<string> | null | undefined;
  /** Excludes strings containing this text. Case-sensitive. */
  notContains?: string | null | undefined;
  /** Excludes strings containing this text, ignoring case. */
  notContainsIgnoreCase?: string | null | undefined;
  /** Excludes strings ending with this text. Case-sensitive. */
  notEndsWith?: string | null | undefined;
  /** Excludes strings starting with this text. Case-sensitive. */
  notStartsWith?: string | null | undefined;
  /** Matches strings starting with this text, with case preserved. */
  startsWith?: string | null | undefined;
  /** Matches strings starting with this text, ignoring case. */
  startsWithIgnoreCase?: string | null | undefined;
};

/** String conditions for array items. All conditions must pass, but `some` can match a different item for each. `some.in` tests overlap and `some.nin` requires none; `every.in` compares sets, ignoring order and duplicates, and `every.nin` rejects that set. Empty `in` or `nin` lists match nothing. Single-value conditions ignore empty strings. Empty arrays match `neq`, but no other equality or text condition. `containsIgnoreCaseAndAccent` has no effect on array items. */
export type StringItemComparator = {
  /** Matches strings containing this text. Case-sensitive. */
  contains?: string | null | undefined;
  /** Matches strings containing this text, ignoring case. */
  containsIgnoreCase?: string | null | undefined;
  /** Matches strings containing this text, ignoring case and accents. */
  containsIgnoreCaseAndAccent?: string | null | undefined;
  /** Matches strings ending with this text. Case-sensitive. */
  endsWith?: string | null | undefined;
  /** Matches the given value. */
  eq?: string | null | undefined;
  /** Matches the full string, ignoring case. */
  eqIgnoreCase?: string | null | undefined;
  /** Values to include in the match. For scalar comparisons, matches any listed value. An empty list matches nothing. */
  in?: Array<string> | null | undefined;
  /** Excludes the given value. */
  neq?: string | null | undefined;
  /** Excludes the full string, ignoring case. */
  neqIgnoreCase?: string | null | undefined;
  /** Values to exclude from the match. For scalar comparisons, an empty list adds no restriction. */
  nin?: Array<string> | null | undefined;
  /** Excludes strings containing this text. Case-sensitive. */
  notContains?: string | null | undefined;
  /** Excludes strings containing this text, ignoring case. */
  notContainsIgnoreCase?: string | null | undefined;
  /** Excludes strings ending with this text. Case-sensitive. */
  notEndsWith?: string | null | undefined;
  /** Excludes strings starting with this text. Case-sensitive. */
  notStartsWith?: string | null | undefined;
  /** Matches strings starting with this text, with case preserved. */
  startsWith?: string | null | undefined;
  /** Matches strings starting with this text, ignoring case. */
  startsWithIgnoreCase?: string | null | undefined;
};

/** Compares the integration or intake source recorded on an issue, such as `github`, `slack`, or `email`. Values are service identifiers, not display names. Use `{ null: true }` to find issues without an integration or intake subtype. */
export type SubTypeComparator = {
  /** Matches the given value. */
  eq?: string | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<string> | null | undefined;
  /** Excludes the given value. */
  neq?: string | null | undefined;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<string> | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
};

/** Filters a related collection of teams. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type TeamCollectionFilter = {
  /** Filters that the team's ancestors must satisfy. */
  ancestors?: TeamCollectionFilter | null | undefined;
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<TeamCollectionFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Filters that needs to be matched by all teams. */
  every?: TeamFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<TeamCollectionFilter> | null | undefined;
  /** Conditions on a team’s immediate parent. Use { null: true } to require a top-level team. */
  parent?: NullableTeamFilter | null | undefined;
  /** Filters that needs to be matched by some teams. */
  some?: TeamFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters teams by name, key, visibility, retirement, people, hierarchy, issues, or release pipelines. Supplied conditions must match together; use and and or to combine nested filters. */
export type TeamFilter = {
  /** Conditions on the parent team and all teams above it in the hierarchy. The team itself is excluded. */
  ancestors?: TeamCollectionFilter | null | undefined;
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<TeamFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the team description. */
  description?: NullableStringComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Filters that the team's issues must satisfy. */
  issues?: IssueCollectionFilter | null | undefined;
  /** The team key used as the prefix of its issue identifiers, such as ENG in ENG-123. */
  key?: StringComparator | null | undefined;
  /** Filters that the team's members must satisfy. */
  members?: UserCollectionFilter | null | undefined;
  /** Comparator for the team name. */
  name?: StringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<TeamFilter> | null | undefined;
  /** Conditions on users who own this team. Team ownership is separate from the workspace owner role. */
  owners?: UserCollectionFilter | null | undefined;
  /** Conditions on the immediate parent team. Use { null: true } to find top-level teams. */
  parent?: NullableTeamFilter | null | undefined;
  /** [DEPRECATED] Comparator for the team privacy. */
  private?: BooleanComparator | null | undefined;
  /** Conditions on release pipelines associated with the team. To combine tests, put each in a separate and entry: at one level, and takes precedence over or, then length, then every, then some or direct properties. */
  releasePipelines?: ReleasePipelineCollectionFilter | null | undefined;
  /** Filters that the private team forming this team's visibility boundary must satisfy. Only relevant for non-public teams. */
  restrictedBy?: NullableTeamFilter | null | undefined;
  /** The time the team was retired. Use { null: true } for teams that are not retired; retirement is separate from archiving for deletion. */
  retiredAt?: NullableDateComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
  /** Filters that the team's members must satisfy. Alias of `members` matching the filter shape produced by the app; prefer `members`. */
  users?: UserCollectionFilter | null | undefined;
  /** Comparator for the team visibility. */
  visibility?: TeamVisibilityComparator | null | undefined;
};

/** The visibility of a team. A team can be public, private, or restricted within an enclosing private-team boundary. */
export type TeamVisibility =
  | 'private'
  | 'public'
  | 'restricted';

/** Filters teams by visibility: `public` teams have no private-team boundary, `restricted` teams inherit one from a parent, and `private` teams define their own. All supplied conditions must match. Filtering does not grant access to teams you cannot view. */
export type TeamVisibilityComparator = {
  /** Matches teams with this visibility. */
  eq?: TeamVisibility | null | undefined;
  /** Matches any visibility in the list. An empty list matches no teams. */
  in?: Array<TeamVisibility> | null | undefined;
  /** Excludes teams with this visibility. */
  neq?: TeamVisibility | null | undefined;
  /** Excludes every visibility in the list. An empty list adds no restriction. */
  nin?: Array<TeamVisibility> | null | undefined;
};

/** Filters a related collection of users. Use some or every to test its members and length to test its size, for example length: { eq: 0 } for an empty collection. Direct property filters act as some only when no collection clause is supplied. */
export type UserCollectionFilter = {
  /** Whether the user is active in the workspace. This is account membership state, not whether the user is currently online. */
  active?: BooleanComparator | null | undefined;
  /** Whether the user has the workspace admin role. Workspace owners have a separate role; use owner to test for them. */
  admin?: BooleanComparator | null | undefined;
  /** All of these collection conditions must match. Each can test a different member of the collection. */
  and?: Array<UserCollectionFilter> | null | undefined;
  /** Whether the user represents an installed application rather than a person. */
  app?: BooleanComparator | null | undefined;
  /** Conditions on issues assigned to the user. Use some to find a user with a matching issue, or length to test the number of assigned issues. */
  assignedIssues?: IssueCollectionFilter | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the user's display name. */
  displayName?: StringComparator | null | undefined;
  /** Comparator for the user's email. */
  email?: StringComparator | null | undefined;
  /** Filters that needs to be matched by all users. */
  every?: UserFilter | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the user's invited status. */
  invited?: BooleanComparator | null | undefined;
  /** Comparator for the user's invited status. */
  isInvited?: BooleanComparator | null | undefined;
  /** Use { eq: true } for the authenticated user or { eq: false } for other users. The value is a BooleanComparator, not a bare boolean. */
  isMe?: BooleanComparator | null | undefined;
  /** The number of related objects, before applying some or every. Use { eq: 0 } to find an empty collection. */
  length?: NumberComparator | null | undefined;
  /** Comparator for the user's name. */
  name?: StringComparator | null | undefined;
  /** At least one of these collection conditions must match. */
  or?: Array<UserCollectionFilter> | null | undefined;
  /** Whether the user has the workspace owner role. This does not test ownership of a team. */
  owner?: BooleanComparator | null | undefined;
  /** Filters that needs to be matched by some users. */
  some?: UserFilter | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters users by identity, workspace role, active or invited state, or assigned issues. Supplied conditions must match together; use and and or to combine nested filters. */
export type UserFilter = {
  /** Whether the user is active in the workspace. This is account membership state, not whether the user is currently online. */
  active?: BooleanComparator | null | undefined;
  /** Whether the user has the workspace admin role. Workspace owners have a separate role; use owner to test for them. */
  admin?: BooleanComparator | null | undefined;
  /** All of these nested filters must match, in addition to the other conditions on this filter. */
  and?: Array<UserFilter> | null | undefined;
  /** Whether the user represents an installed application rather than a person. */
  app?: BooleanComparator | null | undefined;
  /** Conditions on issues assigned to the user. Use some to find a user with a matching issue, or length to test the number of assigned issues. */
  assignedIssues?: IssueCollectionFilter | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Comparator for the user's display name. */
  displayName?: StringComparator | null | undefined;
  /** Comparator for the user's email. */
  email?: StringComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Comparator for the user's invited status. */
  invited?: BooleanComparator | null | undefined;
  /** Comparator for the user's invited status. */
  isInvited?: BooleanComparator | null | undefined;
  /** Use { eq: true } for the authenticated user or { eq: false } for other users. The value is a BooleanComparator, not a bare boolean. */
  isMe?: BooleanComparator | null | undefined;
  /** Comparator for the user's name. */
  name?: StringComparator | null | undefined;
  /** At least one of these nested filters must match, in addition to the other conditions on this filter. An empty list is ignored. */
  or?: Array<UserFilter> | null | undefined;
  /** Whether the user has the workspace owner role. This does not test ownership of a team. */
  owner?: BooleanComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

/** Filters the workflow that created an issue, using its workflow definition ID. This describes creation provenance, not workflows that later updated the issue. `neq` and `nin` also match issues without a workflow source; use `{ null: false }` to require one. */
export type WorkflowDefinitionIdComparator = {
  /** Matches the given value. */
  eq?: string | number | null | undefined;
  /** Matches any value in the list. An empty list matches nothing. */
  in?: Array<string | number> | null | undefined;
  /** Excludes the given value. */
  neq?: string | number | null | undefined;
  /** Excludes every value in the list, and includes null. An empty list adds no restriction. */
  nin?: Array<string | number> | null | undefined;
  /** Set to true to match resources with no value, or false to require a value. For example, `{ null: true }` finds unset values; `{ eq: null }` is not a substitute. */
  null?: boolean | null | undefined;
};

/** Conditions used to select issue statuses. Supplied fields are combined with AND; use `or` to accept alternatives and `and` to group conditions. */
export type WorkflowStateFilter = {
  /** Conditions that the issue status must all match. These are combined with the other fields in this filter. */
  and?: Array<WorkflowStateFilter> | null | undefined;
  /** Filters by creation time. Use a fixed timestamp or a relative duration, such as `{ gte: "-P7D" }` for resources created in the last seven days. */
  createdAt?: DateComparator | null | undefined;
  /** Conditions on the status’s explanatory text. */
  description?: StringComparator | null | undefined;
  /** Filters by the resource's stable UUID. Use `eq` for one ID or `in` for a list of IDs. */
  id?: IdComparator | null | undefined;
  /** Conditions on issues currently in this status. For example, length: { eq: 0 } selects statuses with no issues included by the query’s archive settings. */
  issues?: IssueCollectionFilter | null | undefined;
  /** Conditions on the status name shown in Linear. Use type when you want the same workflow category across teams with different names. */
  name?: StringComparator | null | undefined;
  /** Alternative conditions; the issue status must match at least one. Other fields at this level must still match. An empty list adds no condition. */
  or?: Array<WorkflowStateFilter> | null | undefined;
  /** Conditions on the status’s order within its workflow category. Lower values appear earlier. */
  position?: NumberComparator | null | undefined;
  /** Conditions on the team that owns the status. */
  team?: TeamFilter | null | undefined;
  /** Comparator for the workflow state type. Possible values are "triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate". */
  type?: StringComparator | null | undefined;
  /** Filters by the last meaningful update time. Some background changes do not advance it. Use `gte` and `lt` together to select a time window. */
  updatedAt?: DateComparator | null | undefined;
};

export type BoardSubmissionMutationVariables = Exact<{
  input: IssueCreateInput;
}>;


export type BoardSubmissionMutation = { issueCreate: { success: boolean, issue: { id: string, title: string, state: { type: string } } | null } };

export type ConversationRootsQueryVariables = Exact<{
  filter?: CommentFilter | null | undefined;
  after?: string | null | undefined;
}>;


export type ConversationRootsQuery = { viewer: { id: string }, comments: { nodes: Array<{ id: string, body: string, createdAt: unknown, parent: { id: string } | null, user: { id: string } | null, issue: { id: string, state: { type: string }, team: { key: string } } | null }>, pageInfo: { hasNextPage: boolean, endCursor: string | null } } };

export type ConversationRepliesQueryVariables = Exact<{
  filter?: CommentFilter | null | undefined;
  after?: string | null | undefined;
}>;


export type ConversationRepliesQuery = { comments: { nodes: Array<{ id: string, body: string, createdAt: unknown, parent: { id: string } | null, user: { id: string, name: string, app: boolean } | null, reactions: Array<{ emoji: string, createdAt: unknown, user: { id: string } | null }> }>, pageInfo: { hasNextPage: boolean, endCursor: string | null } } };

export type ConversationRecordingsQueryVariables = Exact<{
  filter?: CommentFilter | null | undefined;
  after?: string | null | undefined;
}>;


export type ConversationRecordingsQuery = { comments: { nodes: Array<{ body: string, user: { id: string } | null, issue: { id: string } | null }>, pageInfo: { hasNextPage: boolean, endCursor: string | null } } };

export type ConversationRequestsQueryVariables = Exact<{
  filter?: CustomerNeedFilter | null | undefined;
  after?: string | null | undefined;
}>;


export type ConversationRequestsQuery = { customerNeeds: { nodes: Array<{ id: string, body: string | null, issue: { state: { type: string } } | null }>, pageInfo: { hasNextPage: boolean, endCursor: string | null } } };

export type ConversationAnswerExistsQueryVariables = Exact<{
  filter?: CommentFilter | null | undefined;
}>;


export type ConversationAnswerExistsQuery = { comments: { nodes: Array<{ id: string }> } };

export type ConversationAnswerCreateMutationVariables = Exact<{
  input: CommentCreateInput;
}>;


export type ConversationAnswerCreateMutation = { commentCreate: { success: boolean } };

export type PortalCustomerQueryVariables = Exact<{
  filter?: CustomerFilter | null | undefined;
}>;


export type PortalCustomerQuery = { customers: { nodes: Array<{ id: string, name: string }> } };

export type PortalCustomerUpsertMutationVariables = Exact<{
  input: CustomerUpsertInput;
}>;


export type PortalCustomerUpsertMutation = { customerUpsert: { success: boolean, customer: { id: string } } };

export type PortalCustomerNameMutationVariables = Exact<{
  id: string;
  input: CustomerUpdateInput;
}>;


export type PortalCustomerNameMutation = { customerUpdate: { success: boolean } };

export type BoardIssuesQueryVariables = Exact<{
  filter?: IssueFilter | null | undefined;
  after?: string | null | undefined;
}>;


export type BoardIssuesQuery = { issues: { nodes: Array<{ id: string, title: string, state: { type: string }, needs: { nodes: Array<{ priority: number }>, pageInfo: { hasNextPage: boolean, endCursor: string | null } } }>, pageInfo: { hasNextPage: boolean, endCursor: string | null } } };

export type BoardProjectsQueryVariables = Exact<{
  filter?: ProjectFilter | null | undefined;
  after?: string | null | undefined;
}>;


export type BoardProjectsQuery = { projects: { nodes: Array<{ id: string, name: string, status: { type: ProjectStatusType }, needs: { nodes: Array<{ priority: number }>, pageInfo: { hasNextPage: boolean, endCursor: string | null } } }>, pageInfo: { hasNextPage: boolean, endCursor: string | null } } };

export type IssueNeedsQueryVariables = Exact<{
  id: string;
  after?: string | null | undefined;
}>;


export type IssueNeedsQuery = { issue: { needs: { nodes: Array<{ priority: number }>, pageInfo: { hasNextPage: boolean, endCursor: string | null } } } };

export type ProjectNeedsQueryVariables = Exact<{
  id: string;
  after?: string | null | undefined;
}>;


export type ProjectNeedsQuery = { project: { needs: { nodes: Array<{ priority: number }>, pageInfo: { hasNextPage: boolean, endCursor: string | null } } } };

export type PublicItemQueryVariables = Exact<{
  issues?: IssueFilter | null | undefined;
  projects?: ProjectFilter | null | undefined;
}>;


export type PublicItemQuery = { issues: { nodes: Array<{ id: string, title: string, state: { type: string } }> }, projects: { nodes: Array<{ id: string, name: string, status: { type: ProjectStatusType } }> } };

export type CustomerRequestsQueryVariables = Exact<{
  filter?: CustomerNeedFilter | null | undefined;
  after?: string | null | undefined;
}>;


export type CustomerRequestsQuery = { customerNeeds: { nodes: Array<{ id: string, priority: number, body: string | null, issue: { id: string } | null, originalIssue: { id: string } | null, project: { id: string } | null }>, pageInfo: { hasNextPage: boolean, endCursor: string | null } } };

export type RequestCreateMutationVariables = Exact<{
  input: CustomerNeedCreateInput;
}>;


export type RequestCreateMutation = { customerNeedCreate: { success: boolean } };

export type RequestUpdateMutationVariables = Exact<{
  id: string;
  input: CustomerNeedUpdateInput;
}>;


export type RequestUpdateMutation = { customerNeedUpdate: { success: boolean } };

export type RequestDeleteMutationVariables = Exact<{
  id: string;
}>;


export type RequestDeleteMutation = { customerNeedDelete: { success: boolean } };

export type PortalTeamQueryVariables = Exact<{
  filter?: TeamFilter | null | undefined;
}>;


export type PortalTeamQuery = { teams: { nodes: Array<{ id: string, triageEnabled: boolean, triageIssueState: { id: string } | null, defaultIssueState: { id: string } | null }> } };

export type UploadTicketMutationVariables = Exact<{
  contentType: string;
  filename: string;
  size: number;
}>;


export type UploadTicketMutation = { fileUpload: { success: boolean, uploadFile: { uploadUrl: string, assetUrl: string, headers: Array<{ key: string, value: string }> } | null } };

export type PortalLabelsQueryVariables = Exact<{
  issueFilter?: IssueLabelFilter | null | undefined;
  projectFilter?: ProjectLabelFilter | null | undefined;
}>;


export type PortalLabelsQuery = { issueLabels: { nodes: Array<{ id: string }> }, projectLabels: { nodes: Array<{ id: string }> } };

export type PortalProjectLabelCreateMutationVariables = Exact<{
  input: ProjectLabelCreateInput;
}>;


export type PortalProjectLabelCreateMutation = { projectLabelCreate: { success: boolean } };

export type PortalIssueLabelCreateMutationVariables = Exact<{
  input: IssueLabelCreateInput;
}>;


export type PortalIssueLabelCreateMutation = { issueLabelCreate: { success: boolean, issueLabel: { id: string } } };

export type FeedbackIssueQueryVariables = Exact<{
  filter?: IssueFilter | null | undefined;
}>;


export type FeedbackIssueQuery = { issues: { nodes: Array<{ id: string }> } };

export type FeedbackRequestQueryVariables = Exact<{
  filter?: CustomerNeedFilter | null | undefined;
}>;


export type FeedbackRequestQuery = { customerNeeds: { nodes: Array<{ id: string }> } };

export type FeedbackIssueCreateMutationVariables = Exact<{
  input: IssueCreateInput;
}>;


export type FeedbackIssueCreateMutation = { issueCreate: { success: boolean } };

export type FeedbackRequestCreateMutationVariables = Exact<{
  input: CustomerNeedCreateInput;
}>;


export type FeedbackRequestCreateMutation = { customerNeedCreate: { success: boolean } };

export type ReplyCommentQueryVariables = Exact<{
  filter?: CommentFilter | null | undefined;
}>;


export type ReplyCommentQuery = { viewer: { id: string }, comments: { nodes: Array<{ body: string, createdAt: unknown, editedAt: unknown, parent: { id: string, body: string, user: { id: string } | null, parent: { id: string } | null } | null, user: { id: string, name: string, app: boolean, active: boolean, guest: boolean } | null, botActor: { id: string | null } | null, externalUser: { id: string } | null, onBehalfOf: { id: string } | null, reactions: Array<{ emoji: string, user: { id: string } | null }>, issue: { id: string, team: { key: string } } | null }> } };

export type MessageRequestQueryVariables = Exact<{
  filter?: CustomerNeedFilter | null | undefined;
}>;


export type MessageRequestQuery = { customerNeeds: { nodes: Array<{ body: string | null }> } };

export type ReplyReactionMutationVariables = Exact<{
  input: ReactionCreateInput;
}>;


export type ReplyReactionMutation = { reactionCreate: { success: boolean } };

export type ReplyNoteMutationVariables = Exact<{
  input: CommentCreateInput;
}>;


export type ReplyNoteMutation = { commentCreate: { success: boolean } };

export type ReplyNoteExistsQueryVariables = Exact<{
  filter?: CommentFilter | null | undefined;
}>;


export type ReplyNoteExistsQuery = { comments: { nodes: Array<{ id: string }> } };

export type AnswerThreadQueryVariables = Exact<{
  filter?: CommentFilter | null | undefined;
}>;


export type AnswerThreadQuery = { viewer: { id: string }, comments: { nodes: Array<{ body: string, parent: { id: string } | null, user: { id: string } | null, issue: { id: string, team: { key: string } } | null }> } };

export type AnswerExistsQueryVariables = Exact<{
  filter?: CommentFilter | null | undefined;
}>;


export type AnswerExistsQuery = { comments: { nodes: Array<{ id: string }> } };

export type AnswerCreateMutationVariables = Exact<{
  input: CommentCreateInput;
}>;


export type AnswerCreateMutation = { commentCreate: { success: boolean } };

export type ThreadLookupQueryVariables = Exact<{
  filter?: CommentFilter | null | undefined;
}>;


export type ThreadLookupQuery = { viewer: { id: string }, comments: { nodes: Array<{ id: string, body: string, user: { id: string } | null }> } };

export type ThreadRepliesQueryVariables = Exact<{
  filter?: CommentFilter | null | undefined;
}>;


export type ThreadRepliesQuery = { comments: { nodes: Array<{ id: string }> } };

export type ThreadCreateMutationVariables = Exact<{
  input: CommentCreateInput;
}>;


export type ThreadCreateMutation = { commentCreate: { success: boolean } };

export type ThreadUpdateMutationVariables = Exact<{
  id: string;
  input: CommentUpdateInput;
}>;


export type ThreadUpdateMutation = { commentUpdate: { success: boolean } };

export type ThreadDeleteMutationVariables = Exact<{
  id: string;
}>;


export type ThreadDeleteMutation = { commentDelete: { success: boolean } };

export type VideoTargetQueryVariables = Exact<{
  filter?: IssueFilter | null | undefined;
}>;


export type VideoTargetQuery = { issues: { nodes: Array<{ createdAt: unknown }> } };

export type VideoCommentQueryVariables = Exact<{
  filter?: CommentFilter | null | undefined;
}>;


export type VideoCommentQuery = { comments: { nodes: Array<{ id: string }> } };

export type VideoCommentCreateMutationVariables = Exact<{
  input: CommentCreateInput;
}>;


export type VideoCommentCreateMutation = { commentCreate: { success: boolean } };


export const BoardSubmissionDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"BoardSubmission"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"IssueCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"issueCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}},{"kind":"Field","name":{"kind":"Name","value":"issue"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"title"}},{"kind":"Field","name":{"kind":"Name","value":"state"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"type"}}]}}]}}]}}]}}]} as unknown as DocumentNode<BoardSubmissionMutation, BoardSubmissionMutationVariables>;
export const ConversationRootsDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"ConversationRoots"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentFilter"}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"after"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"viewer"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"comments"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"100"}},{"kind":"Argument","name":{"kind":"Name","value":"after"},"value":{"kind":"Variable","name":{"kind":"Name","value":"after"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"body"}},{"kind":"Field","name":{"kind":"Name","value":"createdAt"}},{"kind":"Field","name":{"kind":"Name","value":"parent"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"user"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"issue"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"state"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"type"}}]}},{"kind":"Field","name":{"kind":"Name","value":"team"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"key"}}]}}]}}]}},{"kind":"Field","name":{"kind":"Name","value":"pageInfo"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"hasNextPage"}},{"kind":"Field","name":{"kind":"Name","value":"endCursor"}}]}}]}}]}}]} as unknown as DocumentNode<ConversationRootsQuery, ConversationRootsQueryVariables>;
export const ConversationRepliesDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"ConversationReplies"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentFilter"}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"after"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"comments"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"100"}},{"kind":"Argument","name":{"kind":"Name","value":"after"},"value":{"kind":"Variable","name":{"kind":"Name","value":"after"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"body"}},{"kind":"Field","name":{"kind":"Name","value":"createdAt"}},{"kind":"Field","name":{"kind":"Name","value":"parent"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"user"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"name"}},{"kind":"Field","name":{"kind":"Name","value":"app"}}]}},{"kind":"Field","name":{"kind":"Name","value":"reactions"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"emoji"}},{"kind":"Field","name":{"kind":"Name","value":"createdAt"}},{"kind":"Field","name":{"kind":"Name","value":"user"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}},{"kind":"Field","name":{"kind":"Name","value":"pageInfo"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"hasNextPage"}},{"kind":"Field","name":{"kind":"Name","value":"endCursor"}}]}}]}}]}}]} as unknown as DocumentNode<ConversationRepliesQuery, ConversationRepliesQueryVariables>;
export const ConversationRecordingsDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"ConversationRecordings"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentFilter"}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"after"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"comments"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"100"}},{"kind":"Argument","name":{"kind":"Name","value":"after"},"value":{"kind":"Variable","name":{"kind":"Name","value":"after"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"body"}},{"kind":"Field","name":{"kind":"Name","value":"user"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"issue"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}},{"kind":"Field","name":{"kind":"Name","value":"pageInfo"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"hasNextPage"}},{"kind":"Field","name":{"kind":"Name","value":"endCursor"}}]}}]}}]}}]} as unknown as DocumentNode<ConversationRecordingsQuery, ConversationRecordingsQueryVariables>;
export const ConversationRequestsDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"ConversationRequests"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CustomerNeedFilter"}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"after"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"customerNeeds"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"100"}},{"kind":"Argument","name":{"kind":"Name","value":"after"},"value":{"kind":"Variable","name":{"kind":"Name","value":"after"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"body"}},{"kind":"Field","name":{"kind":"Name","value":"issue"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"state"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"type"}}]}}]}}]}},{"kind":"Field","name":{"kind":"Name","value":"pageInfo"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"hasNextPage"}},{"kind":"Field","name":{"kind":"Name","value":"endCursor"}}]}}]}}]}}]} as unknown as DocumentNode<ConversationRequestsQuery, ConversationRequestsQueryVariables>;
export const ConversationAnswerExistsDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"ConversationAnswerExists"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"comments"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}},{"kind":"Argument","name":{"kind":"Name","value":"includeArchived"},"value":{"kind":"BooleanValue","value":true}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]} as unknown as DocumentNode<ConversationAnswerExistsQuery, ConversationAnswerExistsQueryVariables>;
export const ConversationAnswerCreateDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"ConversationAnswerCreate"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"commentCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<ConversationAnswerCreateMutation, ConversationAnswerCreateMutationVariables>;
export const PortalCustomerDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"PortalCustomer"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CustomerFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"customers"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"name"}}]}}]}}]}}]} as unknown as DocumentNode<PortalCustomerQuery, PortalCustomerQueryVariables>;
export const PortalCustomerUpsertDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"PortalCustomerUpsert"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"CustomerUpsertInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"customerUpsert"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}},{"kind":"Field","name":{"kind":"Name","value":"customer"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]} as unknown as DocumentNode<PortalCustomerUpsertMutation, PortalCustomerUpsertMutationVariables>;
export const PortalCustomerNameDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"PortalCustomerName"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"id"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"CustomerUpdateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"customerUpdate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"id"},"value":{"kind":"Variable","name":{"kind":"Name","value":"id"}}},{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<PortalCustomerNameMutation, PortalCustomerNameMutationVariables>;
export const BoardIssuesDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"BoardIssues"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"IssueFilter"}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"after"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"issues"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"50"}},{"kind":"Argument","name":{"kind":"Name","value":"after"},"value":{"kind":"Variable","name":{"kind":"Name","value":"after"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"title"}},{"kind":"Field","name":{"kind":"Name","value":"state"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"type"}}]}},{"kind":"Field","name":{"kind":"Name","value":"needs"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"50"}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"priority"}}]}},{"kind":"Field","name":{"kind":"Name","value":"pageInfo"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"hasNextPage"}},{"kind":"Field","name":{"kind":"Name","value":"endCursor"}}]}}]}}]}},{"kind":"Field","name":{"kind":"Name","value":"pageInfo"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"hasNextPage"}},{"kind":"Field","name":{"kind":"Name","value":"endCursor"}}]}}]}}]}}]} as unknown as DocumentNode<BoardIssuesQuery, BoardIssuesQueryVariables>;
export const BoardProjectsDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"BoardProjects"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"ProjectFilter"}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"after"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"projects"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"50"}},{"kind":"Argument","name":{"kind":"Name","value":"after"},"value":{"kind":"Variable","name":{"kind":"Name","value":"after"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"name"}},{"kind":"Field","name":{"kind":"Name","value":"status"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"type"}}]}},{"kind":"Field","name":{"kind":"Name","value":"needs"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"50"}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"priority"}}]}},{"kind":"Field","name":{"kind":"Name","value":"pageInfo"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"hasNextPage"}},{"kind":"Field","name":{"kind":"Name","value":"endCursor"}}]}}]}}]}},{"kind":"Field","name":{"kind":"Name","value":"pageInfo"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"hasNextPage"}},{"kind":"Field","name":{"kind":"Name","value":"endCursor"}}]}}]}}]}}]} as unknown as DocumentNode<BoardProjectsQuery, BoardProjectsQueryVariables>;
export const IssueNeedsDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"IssueNeeds"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"id"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"after"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"issue"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"id"},"value":{"kind":"Variable","name":{"kind":"Name","value":"id"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"needs"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"250"}},{"kind":"Argument","name":{"kind":"Name","value":"after"},"value":{"kind":"Variable","name":{"kind":"Name","value":"after"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"priority"}}]}},{"kind":"Field","name":{"kind":"Name","value":"pageInfo"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"hasNextPage"}},{"kind":"Field","name":{"kind":"Name","value":"endCursor"}}]}}]}}]}}]}}]} as unknown as DocumentNode<IssueNeedsQuery, IssueNeedsQueryVariables>;
export const ProjectNeedsDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"ProjectNeeds"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"id"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"after"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"project"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"id"},"value":{"kind":"Variable","name":{"kind":"Name","value":"id"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"needs"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"250"}},{"kind":"Argument","name":{"kind":"Name","value":"after"},"value":{"kind":"Variable","name":{"kind":"Name","value":"after"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"priority"}}]}},{"kind":"Field","name":{"kind":"Name","value":"pageInfo"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"hasNextPage"}},{"kind":"Field","name":{"kind":"Name","value":"endCursor"}}]}}]}}]}}]}}]} as unknown as DocumentNode<ProjectNeedsQuery, ProjectNeedsQueryVariables>;
export const PublicItemDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"PublicItem"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"issues"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"IssueFilter"}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"projects"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"ProjectFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"issues"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"issues"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"title"}},{"kind":"Field","name":{"kind":"Name","value":"state"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"type"}}]}}]}}]}},{"kind":"Field","name":{"kind":"Name","value":"projects"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"projects"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"name"}},{"kind":"Field","name":{"kind":"Name","value":"status"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"type"}}]}}]}}]}}]}}]} as unknown as DocumentNode<PublicItemQuery, PublicItemQueryVariables>;
export const CustomerRequestsDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"CustomerRequests"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CustomerNeedFilter"}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"after"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"customerNeeds"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"50"}},{"kind":"Argument","name":{"kind":"Name","value":"after"},"value":{"kind":"Variable","name":{"kind":"Name","value":"after"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"priority"}},{"kind":"Field","name":{"kind":"Name","value":"body"}},{"kind":"Field","name":{"kind":"Name","value":"issue"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"originalIssue"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"project"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}},{"kind":"Field","name":{"kind":"Name","value":"pageInfo"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"hasNextPage"}},{"kind":"Field","name":{"kind":"Name","value":"endCursor"}}]}}]}}]}}]} as unknown as DocumentNode<CustomerRequestsQuery, CustomerRequestsQueryVariables>;
export const RequestCreateDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"RequestCreate"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"CustomerNeedCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"customerNeedCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<RequestCreateMutation, RequestCreateMutationVariables>;
export const RequestUpdateDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"RequestUpdate"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"id"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"CustomerNeedUpdateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"customerNeedUpdate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"id"},"value":{"kind":"Variable","name":{"kind":"Name","value":"id"}}},{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<RequestUpdateMutation, RequestUpdateMutationVariables>;
export const RequestDeleteDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"RequestDelete"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"id"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"customerNeedDelete"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"id"},"value":{"kind":"Variable","name":{"kind":"Name","value":"id"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<RequestDeleteMutation, RequestDeleteMutationVariables>;
export const PortalTeamDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"PortalTeam"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"TeamFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"teams"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}},{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"triageEnabled"}},{"kind":"Field","name":{"kind":"Name","value":"triageIssueState"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"defaultIssueState"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]}}]} as unknown as DocumentNode<PortalTeamQuery, PortalTeamQueryVariables>;
export const UploadTicketDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"UploadTicket"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"contentType"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filename"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"size"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"Int"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"fileUpload"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"contentType"},"value":{"kind":"Variable","name":{"kind":"Name","value":"contentType"}}},{"kind":"Argument","name":{"kind":"Name","value":"filename"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filename"}}},{"kind":"Argument","name":{"kind":"Name","value":"size"},"value":{"kind":"Variable","name":{"kind":"Name","value":"size"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}},{"kind":"Field","name":{"kind":"Name","value":"uploadFile"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"uploadUrl"}},{"kind":"Field","name":{"kind":"Name","value":"assetUrl"}},{"kind":"Field","name":{"kind":"Name","value":"headers"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"key"}},{"kind":"Field","name":{"kind":"Name","value":"value"}}]}}]}}]}}]}}]} as unknown as DocumentNode<UploadTicketMutation, UploadTicketMutationVariables>;
export const PortalLabelsDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"PortalLabels"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"issueFilter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"IssueLabelFilter"}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"projectFilter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"ProjectLabelFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"issueLabels"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}},{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"issueFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}},{"kind":"Field","name":{"kind":"Name","value":"projectLabels"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}},{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"projectFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]} as unknown as DocumentNode<PortalLabelsQuery, PortalLabelsQueryVariables>;
export const PortalProjectLabelCreateDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"PortalProjectLabelCreate"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"ProjectLabelCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"projectLabelCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<PortalProjectLabelCreateMutation, PortalProjectLabelCreateMutationVariables>;
export const PortalIssueLabelCreateDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"PortalIssueLabelCreate"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"IssueLabelCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"issueLabelCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}},{"kind":"Field","name":{"kind":"Name","value":"issueLabel"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]} as unknown as DocumentNode<PortalIssueLabelCreateMutation, PortalIssueLabelCreateMutationVariables>;
export const FeedbackIssueDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"FeedbackIssue"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"IssueFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"issues"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}},{"kind":"Argument","name":{"kind":"Name","value":"includeArchived"},"value":{"kind":"BooleanValue","value":true}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]} as unknown as DocumentNode<FeedbackIssueQuery, FeedbackIssueQueryVariables>;
export const FeedbackRequestDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"FeedbackRequest"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CustomerNeedFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"customerNeeds"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}},{"kind":"Argument","name":{"kind":"Name","value":"includeArchived"},"value":{"kind":"BooleanValue","value":true}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]} as unknown as DocumentNode<FeedbackRequestQuery, FeedbackRequestQueryVariables>;
export const FeedbackIssueCreateDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"FeedbackIssueCreate"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"IssueCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"issueCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<FeedbackIssueCreateMutation, FeedbackIssueCreateMutationVariables>;
export const FeedbackRequestCreateDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"FeedbackRequestCreate"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"CustomerNeedCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"customerNeedCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<FeedbackRequestCreateMutation, FeedbackRequestCreateMutationVariables>;
export const ReplyCommentDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"ReplyComment"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"viewer"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"comments"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"body"}},{"kind":"Field","name":{"kind":"Name","value":"createdAt"}},{"kind":"Field","name":{"kind":"Name","value":"editedAt"}},{"kind":"Field","name":{"kind":"Name","value":"parent"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"body"}},{"kind":"Field","name":{"kind":"Name","value":"user"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"parent"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}},{"kind":"Field","name":{"kind":"Name","value":"user"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"name"}},{"kind":"Field","name":{"kind":"Name","value":"app"}},{"kind":"Field","name":{"kind":"Name","value":"active"}},{"kind":"Field","name":{"kind":"Name","value":"guest"}}]}},{"kind":"Field","name":{"kind":"Name","value":"botActor"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"externalUser"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"onBehalfOf"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"reactions"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"emoji"}},{"kind":"Field","name":{"kind":"Name","value":"user"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}},{"kind":"Field","name":{"kind":"Name","value":"issue"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"team"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"key"}}]}}]}}]}}]}}]}}]} as unknown as DocumentNode<ReplyCommentQuery, ReplyCommentQueryVariables>;
export const MessageRequestDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"MessageRequest"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CustomerNeedFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"customerNeeds"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"body"}}]}}]}}]}}]} as unknown as DocumentNode<MessageRequestQuery, MessageRequestQueryVariables>;
export const ReplyReactionDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"ReplyReaction"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"ReactionCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"reactionCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<ReplyReactionMutation, ReplyReactionMutationVariables>;
export const ReplyNoteDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"ReplyNote"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"commentCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<ReplyNoteMutation, ReplyNoteMutationVariables>;
export const ReplyNoteExistsDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"ReplyNoteExists"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"comments"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}},{"kind":"Argument","name":{"kind":"Name","value":"includeArchived"},"value":{"kind":"BooleanValue","value":true}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]} as unknown as DocumentNode<ReplyNoteExistsQuery, ReplyNoteExistsQueryVariables>;
export const AnswerThreadDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"AnswerThread"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"viewer"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"comments"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"body"}},{"kind":"Field","name":{"kind":"Name","value":"parent"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"user"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"issue"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"team"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"key"}}]}}]}}]}}]}}]}}]} as unknown as DocumentNode<AnswerThreadQuery, AnswerThreadQueryVariables>;
export const AnswerExistsDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"AnswerExists"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"comments"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}},{"kind":"Argument","name":{"kind":"Name","value":"includeArchived"},"value":{"kind":"BooleanValue","value":true}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]} as unknown as DocumentNode<AnswerExistsQuery, AnswerExistsQueryVariables>;
export const AnswerCreateDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"AnswerCreate"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"commentCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<AnswerCreateMutation, AnswerCreateMutationVariables>;
export const ThreadLookupDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"ThreadLookup"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"viewer"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}},{"kind":"Field","name":{"kind":"Name","value":"comments"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"50"}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}},{"kind":"Field","name":{"kind":"Name","value":"body"}},{"kind":"Field","name":{"kind":"Name","value":"user"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]}}]} as unknown as DocumentNode<ThreadLookupQuery, ThreadLookupQueryVariables>;
export const ThreadRepliesDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"ThreadReplies"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"comments"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}},{"kind":"Argument","name":{"kind":"Name","value":"includeArchived"},"value":{"kind":"BooleanValue","value":true}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]} as unknown as DocumentNode<ThreadRepliesQuery, ThreadRepliesQueryVariables>;
export const ThreadCreateDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"ThreadCreate"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"commentCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<ThreadCreateMutation, ThreadCreateMutationVariables>;
export const ThreadUpdateDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"ThreadUpdate"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"id"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}},{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentUpdateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"commentUpdate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"id"},"value":{"kind":"Variable","name":{"kind":"Name","value":"id"}}},{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<ThreadUpdateMutation, ThreadUpdateMutationVariables>;
export const ThreadDeleteDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"ThreadDelete"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"id"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"String"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"commentDelete"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"id"},"value":{"kind":"Variable","name":{"kind":"Name","value":"id"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<ThreadDeleteMutation, ThreadDeleteMutationVariables>;
export const VideoTargetDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"VideoTarget"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"IssueFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"issues"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"createdAt"}}]}}]}}]}}]} as unknown as DocumentNode<VideoTargetQuery, VideoTargetQueryVariables>;
export const VideoCommentDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"query","name":{"kind":"Name","value":"VideoComment"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"filter"}},"type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentFilter"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"comments"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"filter"},"value":{"kind":"Variable","name":{"kind":"Name","value":"filter"}}},{"kind":"Argument","name":{"kind":"Name","value":"first"},"value":{"kind":"IntValue","value":"1"}},{"kind":"Argument","name":{"kind":"Name","value":"includeArchived"},"value":{"kind":"BooleanValue","value":true}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"nodes"},"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"id"}}]}}]}}]}}]} as unknown as DocumentNode<VideoCommentQuery, VideoCommentQueryVariables>;
export const VideoCommentCreateDocument = {"kind":"Document","definitions":[{"kind":"OperationDefinition","operation":"mutation","name":{"kind":"Name","value":"VideoCommentCreate"},"variableDefinitions":[{"kind":"VariableDefinition","variable":{"kind":"Variable","name":{"kind":"Name","value":"input"}},"type":{"kind":"NonNullType","type":{"kind":"NamedType","name":{"kind":"Name","value":"CommentCreateInput"}}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"commentCreate"},"arguments":[{"kind":"Argument","name":{"kind":"Name","value":"input"},"value":{"kind":"Variable","name":{"kind":"Name","value":"input"}}}],"selectionSet":{"kind":"SelectionSet","selections":[{"kind":"Field","name":{"kind":"Name","value":"success"}}]}}]}}]} as unknown as DocumentNode<VideoCommentCreateMutation, VideoCommentCreateMutationVariables>;