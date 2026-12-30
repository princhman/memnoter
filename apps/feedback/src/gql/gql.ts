/* eslint-disable */
import * as types from './graphql';
import type { TypedDocumentNode as DocumentNode } from '@graphql-typed-document-node/core';

/**
 * Map of all GraphQL operations in the project.
 *
 * This map has several performance disadvantages:
 * 1. It is not tree-shakeable, so it will include all operations in the project.
 * 2. It is not minifiable, so the string of a GraphQL query will be multiple times inside the bundle.
 * 3. It does not support dead code elimination, so it will add unused operations.
 *
 * Therefore it is highly recommended to use the babel or swc plugin for production.
 * Learn more about it here: https://the-guild.dev/graphql/codegen/plugins/presets/preset-client#reducing-bundle-size
 */
type Documents = {
    "\n  mutation BoardSubmission($input: IssueCreateInput!) {\n    issueCreate(input: $input) {\n      success\n      issue {\n        id\n        title\n        state {\n          type\n        }\n      }\n    }\n  }\n": typeof types.BoardSubmissionDocument,
    "\n  query ConversationRoots($filter: CommentFilter, $after: String) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        createdAt\n        parent {\n          id\n        }\n        user {\n          id\n        }\n        issue {\n          id\n          state {\n            type\n          }\n          team {\n            key\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": typeof types.ConversationRootsDocument,
    "\n  query ConversationReplies($filter: CommentFilter, $after: String) {\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        createdAt\n        parent {\n          id\n        }\n        user {\n          id\n          name\n          app\n        }\n        reactions {\n          emoji\n          createdAt\n          user {\n            id\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": typeof types.ConversationRepliesDocument,
    "\n  query ConversationRecordings($filter: CommentFilter, $after: String) {\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        body\n        user {\n          id\n        }\n        issue {\n          id\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": typeof types.ConversationRecordingsDocument,
    "\n  query ConversationRequests($filter: CustomerNeedFilter, $after: String) {\n    customerNeeds(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        issue {\n          state {\n            type\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": typeof types.ConversationRequestsDocument,
    "\n  query ConversationAnswerExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": typeof types.ConversationAnswerExistsDocument,
    "\n  mutation ConversationAnswerCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n": typeof types.ConversationAnswerCreateDocument,
    "\n  query PortalCustomer($filter: CustomerFilter) {\n    customers(filter: $filter, first: 1) {\n      nodes {\n        id\n        name\n      }\n    }\n  }\n": typeof types.PortalCustomerDocument,
    "\n  mutation PortalCustomerUpsert($input: CustomerUpsertInput!) {\n    customerUpsert(input: $input) {\n      success\n      customer {\n        id\n      }\n    }\n  }\n": typeof types.PortalCustomerUpsertDocument,
    "\n  mutation PortalCustomerName($id: String!, $input: CustomerUpdateInput!) {\n    customerUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n": typeof types.PortalCustomerNameDocument,
    "\n  query BoardIssues($filter: IssueFilter, $after: String) {\n    issues(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        title\n        state {\n          type\n        }\n        needs(first: 50) {\n          nodes {\n            priority\n          }\n          pageInfo {\n            hasNextPage\n            endCursor\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": typeof types.BoardIssuesDocument,
    "\n  query BoardProjects($filter: ProjectFilter, $after: String) {\n    projects(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        name\n        status {\n          type\n        }\n        needs(first: 50) {\n          nodes {\n            priority\n          }\n          pageInfo {\n            hasNextPage\n            endCursor\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": typeof types.BoardProjectsDocument,
    "\n  query IssueNeeds($id: String!, $after: String) {\n    issue(id: $id) {\n      needs(first: 250, after: $after) {\n        nodes {\n          priority\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n": typeof types.IssueNeedsDocument,
    "\n  query ProjectNeeds($id: String!, $after: String) {\n    project(id: $id) {\n      needs(first: 250, after: $after) {\n        nodes {\n          priority\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n": typeof types.ProjectNeedsDocument,
    "\n  query PublicItem($issues: IssueFilter, $projects: ProjectFilter) {\n    issues(filter: $issues, first: 1) {\n      nodes {\n        id\n        title\n        state {\n          type\n        }\n      }\n    }\n    projects(filter: $projects, first: 1) {\n      nodes {\n        id\n        name\n        status {\n          type\n        }\n      }\n    }\n  }\n": typeof types.PublicItemDocument,
    "\n  query CustomerRequests($filter: CustomerNeedFilter, $after: String) {\n    customerNeeds(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        priority\n        body\n        issue {\n          id\n        }\n        originalIssue {\n          id\n        }\n        project {\n          id\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": typeof types.CustomerRequestsDocument,
    "\n  mutation RequestCreate($input: CustomerNeedCreateInput!) {\n    customerNeedCreate(input: $input) {\n      success\n    }\n  }\n": typeof types.RequestCreateDocument,
    "\n  mutation RequestUpdate($id: String!, $input: CustomerNeedUpdateInput!) {\n    customerNeedUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n": typeof types.RequestUpdateDocument,
    "\n  mutation RequestDelete($id: String!) {\n    customerNeedDelete(id: $id) {\n      success\n    }\n  }\n": typeof types.RequestDeleteDocument,
    "\n  query PortalTeam($filter: TeamFilter) {\n    teams(first: 1, filter: $filter) {\n      nodes {\n        id\n        triageEnabled\n        triageIssueState {\n          id\n        }\n        defaultIssueState {\n          id\n        }\n      }\n    }\n  }\n": typeof types.PortalTeamDocument,
    "\n  mutation UploadTicket($contentType: String!, $filename: String!, $size: Int!) {\n    fileUpload(contentType: $contentType, filename: $filename, size: $size) {\n      success\n      uploadFile {\n        uploadUrl\n        assetUrl\n        headers {\n          key\n          value\n        }\n      }\n    }\n  }\n": typeof types.UploadTicketDocument,
    "\n  query PortalLabels($issueFilter: IssueLabelFilter, $projectFilter: ProjectLabelFilter) {\n    issueLabels(first: 1, filter: $issueFilter) {\n      nodes {\n        id\n      }\n    }\n    projectLabels(first: 1, filter: $projectFilter) {\n      nodes {\n        id\n      }\n    }\n  }\n": typeof types.PortalLabelsDocument,
    "\n  mutation PortalProjectLabelCreate($input: ProjectLabelCreateInput!) {\n    projectLabelCreate(input: $input) {\n      success\n    }\n  }\n": typeof types.PortalProjectLabelCreateDocument,
    "\n  mutation PortalIssueLabelCreate($input: IssueLabelCreateInput!) {\n    issueLabelCreate(input: $input) {\n      success\n      issueLabel {\n        id\n      }\n    }\n  }\n": typeof types.PortalIssueLabelCreateDocument,
    "\n  query FeedbackIssue($filter: IssueFilter) {\n    issues(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": typeof types.FeedbackIssueDocument,
    "\n  query FeedbackRequest($filter: CustomerNeedFilter) {\n    customerNeeds(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": typeof types.FeedbackRequestDocument,
    "\n  mutation FeedbackIssueCreate($input: IssueCreateInput!) {\n    issueCreate(input: $input) {\n      success\n    }\n  }\n": typeof types.FeedbackIssueCreateDocument,
    "\n  mutation FeedbackRequestCreate($input: CustomerNeedCreateInput!) {\n    customerNeedCreate(input: $input) {\n      success\n    }\n  }\n": typeof types.FeedbackRequestCreateDocument,
    "\n  query ReplyComment($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 1) {\n      nodes {\n        body\n        createdAt\n        editedAt\n        parent {\n          id\n          body\n          user {\n            id\n          }\n          parent {\n            id\n          }\n        }\n        user {\n          id\n          name\n          app\n          active\n          guest\n        }\n        botActor {\n          id\n        }\n        externalUser {\n          id\n        }\n        onBehalfOf {\n          id\n        }\n        reactions {\n          emoji\n          user {\n            id\n          }\n        }\n        issue {\n          id\n          team {\n            key\n          }\n        }\n      }\n    }\n  }\n": typeof types.ReplyCommentDocument,
    "\n  query MessageRequest($filter: CustomerNeedFilter) {\n    customerNeeds(filter: $filter, first: 1) {\n      nodes {\n        body\n      }\n    }\n  }\n": typeof types.MessageRequestDocument,
    "\n  mutation ReplyReaction($input: ReactionCreateInput!) {\n    reactionCreate(input: $input) {\n      success\n    }\n  }\n": typeof types.ReplyReactionDocument,
    "\n  mutation ReplyNote($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n": typeof types.ReplyNoteDocument,
    "\n  query ReplyNoteExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": typeof types.ReplyNoteExistsDocument,
    "\n  query AnswerThread($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 1) {\n      nodes {\n        body\n        parent {\n          id\n        }\n        user {\n          id\n        }\n        issue {\n          id\n          team {\n            key\n          }\n        }\n      }\n    }\n  }\n": typeof types.AnswerThreadDocument,
    "\n  query AnswerExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": typeof types.AnswerExistsDocument,
    "\n  mutation AnswerCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n": typeof types.AnswerCreateDocument,
    "\n  query ThreadLookup($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 50) {\n      nodes {\n        id\n        body\n        user {\n          id\n        }\n      }\n    }\n  }\n": typeof types.ThreadLookupDocument,
    "\n  query ThreadReplies($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": typeof types.ThreadRepliesDocument,
    "\n  mutation ThreadCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n": typeof types.ThreadCreateDocument,
    "\n  mutation ThreadUpdate($id: String!, $input: CommentUpdateInput!) {\n    commentUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n": typeof types.ThreadUpdateDocument,
    "\n  mutation ThreadDelete($id: String!) {\n    commentDelete(id: $id) {\n      success\n    }\n  }\n": typeof types.ThreadDeleteDocument,
    "\n  query VideoTarget($filter: IssueFilter) {\n    issues(filter: $filter, first: 1) {\n      nodes {\n        createdAt\n      }\n    }\n  }\n": typeof types.VideoTargetDocument,
    "\n  query VideoComment($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": typeof types.VideoCommentDocument,
    "\n  mutation VideoCommentCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n": typeof types.VideoCommentCreateDocument,
};
const documents: Documents = {
    "\n  mutation BoardSubmission($input: IssueCreateInput!) {\n    issueCreate(input: $input) {\n      success\n      issue {\n        id\n        title\n        state {\n          type\n        }\n      }\n    }\n  }\n": types.BoardSubmissionDocument,
    "\n  query ConversationRoots($filter: CommentFilter, $after: String) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        createdAt\n        parent {\n          id\n        }\n        user {\n          id\n        }\n        issue {\n          id\n          state {\n            type\n          }\n          team {\n            key\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": types.ConversationRootsDocument,
    "\n  query ConversationReplies($filter: CommentFilter, $after: String) {\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        createdAt\n        parent {\n          id\n        }\n        user {\n          id\n          name\n          app\n        }\n        reactions {\n          emoji\n          createdAt\n          user {\n            id\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": types.ConversationRepliesDocument,
    "\n  query ConversationRecordings($filter: CommentFilter, $after: String) {\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        body\n        user {\n          id\n        }\n        issue {\n          id\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": types.ConversationRecordingsDocument,
    "\n  query ConversationRequests($filter: CustomerNeedFilter, $after: String) {\n    customerNeeds(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        issue {\n          state {\n            type\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": types.ConversationRequestsDocument,
    "\n  query ConversationAnswerExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": types.ConversationAnswerExistsDocument,
    "\n  mutation ConversationAnswerCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n": types.ConversationAnswerCreateDocument,
    "\n  query PortalCustomer($filter: CustomerFilter) {\n    customers(filter: $filter, first: 1) {\n      nodes {\n        id\n        name\n      }\n    }\n  }\n": types.PortalCustomerDocument,
    "\n  mutation PortalCustomerUpsert($input: CustomerUpsertInput!) {\n    customerUpsert(input: $input) {\n      success\n      customer {\n        id\n      }\n    }\n  }\n": types.PortalCustomerUpsertDocument,
    "\n  mutation PortalCustomerName($id: String!, $input: CustomerUpdateInput!) {\n    customerUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n": types.PortalCustomerNameDocument,
    "\n  query BoardIssues($filter: IssueFilter, $after: String) {\n    issues(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        title\n        state {\n          type\n        }\n        needs(first: 50) {\n          nodes {\n            priority\n          }\n          pageInfo {\n            hasNextPage\n            endCursor\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": types.BoardIssuesDocument,
    "\n  query BoardProjects($filter: ProjectFilter, $after: String) {\n    projects(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        name\n        status {\n          type\n        }\n        needs(first: 50) {\n          nodes {\n            priority\n          }\n          pageInfo {\n            hasNextPage\n            endCursor\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": types.BoardProjectsDocument,
    "\n  query IssueNeeds($id: String!, $after: String) {\n    issue(id: $id) {\n      needs(first: 250, after: $after) {\n        nodes {\n          priority\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n": types.IssueNeedsDocument,
    "\n  query ProjectNeeds($id: String!, $after: String) {\n    project(id: $id) {\n      needs(first: 250, after: $after) {\n        nodes {\n          priority\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n": types.ProjectNeedsDocument,
    "\n  query PublicItem($issues: IssueFilter, $projects: ProjectFilter) {\n    issues(filter: $issues, first: 1) {\n      nodes {\n        id\n        title\n        state {\n          type\n        }\n      }\n    }\n    projects(filter: $projects, first: 1) {\n      nodes {\n        id\n        name\n        status {\n          type\n        }\n      }\n    }\n  }\n": types.PublicItemDocument,
    "\n  query CustomerRequests($filter: CustomerNeedFilter, $after: String) {\n    customerNeeds(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        priority\n        body\n        issue {\n          id\n        }\n        originalIssue {\n          id\n        }\n        project {\n          id\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n": types.CustomerRequestsDocument,
    "\n  mutation RequestCreate($input: CustomerNeedCreateInput!) {\n    customerNeedCreate(input: $input) {\n      success\n    }\n  }\n": types.RequestCreateDocument,
    "\n  mutation RequestUpdate($id: String!, $input: CustomerNeedUpdateInput!) {\n    customerNeedUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n": types.RequestUpdateDocument,
    "\n  mutation RequestDelete($id: String!) {\n    customerNeedDelete(id: $id) {\n      success\n    }\n  }\n": types.RequestDeleteDocument,
    "\n  query PortalTeam($filter: TeamFilter) {\n    teams(first: 1, filter: $filter) {\n      nodes {\n        id\n        triageEnabled\n        triageIssueState {\n          id\n        }\n        defaultIssueState {\n          id\n        }\n      }\n    }\n  }\n": types.PortalTeamDocument,
    "\n  mutation UploadTicket($contentType: String!, $filename: String!, $size: Int!) {\n    fileUpload(contentType: $contentType, filename: $filename, size: $size) {\n      success\n      uploadFile {\n        uploadUrl\n        assetUrl\n        headers {\n          key\n          value\n        }\n      }\n    }\n  }\n": types.UploadTicketDocument,
    "\n  query PortalLabels($issueFilter: IssueLabelFilter, $projectFilter: ProjectLabelFilter) {\n    issueLabels(first: 1, filter: $issueFilter) {\n      nodes {\n        id\n      }\n    }\n    projectLabels(first: 1, filter: $projectFilter) {\n      nodes {\n        id\n      }\n    }\n  }\n": types.PortalLabelsDocument,
    "\n  mutation PortalProjectLabelCreate($input: ProjectLabelCreateInput!) {\n    projectLabelCreate(input: $input) {\n      success\n    }\n  }\n": types.PortalProjectLabelCreateDocument,
    "\n  mutation PortalIssueLabelCreate($input: IssueLabelCreateInput!) {\n    issueLabelCreate(input: $input) {\n      success\n      issueLabel {\n        id\n      }\n    }\n  }\n": types.PortalIssueLabelCreateDocument,
    "\n  query FeedbackIssue($filter: IssueFilter) {\n    issues(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": types.FeedbackIssueDocument,
    "\n  query FeedbackRequest($filter: CustomerNeedFilter) {\n    customerNeeds(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": types.FeedbackRequestDocument,
    "\n  mutation FeedbackIssueCreate($input: IssueCreateInput!) {\n    issueCreate(input: $input) {\n      success\n    }\n  }\n": types.FeedbackIssueCreateDocument,
    "\n  mutation FeedbackRequestCreate($input: CustomerNeedCreateInput!) {\n    customerNeedCreate(input: $input) {\n      success\n    }\n  }\n": types.FeedbackRequestCreateDocument,
    "\n  query ReplyComment($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 1) {\n      nodes {\n        body\n        createdAt\n        editedAt\n        parent {\n          id\n          body\n          user {\n            id\n          }\n          parent {\n            id\n          }\n        }\n        user {\n          id\n          name\n          app\n          active\n          guest\n        }\n        botActor {\n          id\n        }\n        externalUser {\n          id\n        }\n        onBehalfOf {\n          id\n        }\n        reactions {\n          emoji\n          user {\n            id\n          }\n        }\n        issue {\n          id\n          team {\n            key\n          }\n        }\n      }\n    }\n  }\n": types.ReplyCommentDocument,
    "\n  query MessageRequest($filter: CustomerNeedFilter) {\n    customerNeeds(filter: $filter, first: 1) {\n      nodes {\n        body\n      }\n    }\n  }\n": types.MessageRequestDocument,
    "\n  mutation ReplyReaction($input: ReactionCreateInput!) {\n    reactionCreate(input: $input) {\n      success\n    }\n  }\n": types.ReplyReactionDocument,
    "\n  mutation ReplyNote($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n": types.ReplyNoteDocument,
    "\n  query ReplyNoteExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": types.ReplyNoteExistsDocument,
    "\n  query AnswerThread($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 1) {\n      nodes {\n        body\n        parent {\n          id\n        }\n        user {\n          id\n        }\n        issue {\n          id\n          team {\n            key\n          }\n        }\n      }\n    }\n  }\n": types.AnswerThreadDocument,
    "\n  query AnswerExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": types.AnswerExistsDocument,
    "\n  mutation AnswerCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n": types.AnswerCreateDocument,
    "\n  query ThreadLookup($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 50) {\n      nodes {\n        id\n        body\n        user {\n          id\n        }\n      }\n    }\n  }\n": types.ThreadLookupDocument,
    "\n  query ThreadReplies($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": types.ThreadRepliesDocument,
    "\n  mutation ThreadCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n": types.ThreadCreateDocument,
    "\n  mutation ThreadUpdate($id: String!, $input: CommentUpdateInput!) {\n    commentUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n": types.ThreadUpdateDocument,
    "\n  mutation ThreadDelete($id: String!) {\n    commentDelete(id: $id) {\n      success\n    }\n  }\n": types.ThreadDeleteDocument,
    "\n  query VideoTarget($filter: IssueFilter) {\n    issues(filter: $filter, first: 1) {\n      nodes {\n        createdAt\n      }\n    }\n  }\n": types.VideoTargetDocument,
    "\n  query VideoComment($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n": types.VideoCommentDocument,
    "\n  mutation VideoCommentCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n": types.VideoCommentCreateDocument,
};

/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 *
 *
 * @example
 * ```ts
 * const query = graphql(`query GetUser($id: ID!) { user(id: $id) { name } }`);
 * ```
 *
 * The query argument is unknown!
 * Please regenerate the types.
 */
export function graphql(source: string): unknown;

/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation BoardSubmission($input: IssueCreateInput!) {\n    issueCreate(input: $input) {\n      success\n      issue {\n        id\n        title\n        state {\n          type\n        }\n      }\n    }\n  }\n"): (typeof documents)["\n  mutation BoardSubmission($input: IssueCreateInput!) {\n    issueCreate(input: $input) {\n      success\n      issue {\n        id\n        title\n        state {\n          type\n        }\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query ConversationRoots($filter: CommentFilter, $after: String) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        createdAt\n        parent {\n          id\n        }\n        user {\n          id\n        }\n        issue {\n          id\n          state {\n            type\n          }\n          team {\n            key\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"): (typeof documents)["\n  query ConversationRoots($filter: CommentFilter, $after: String) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        createdAt\n        parent {\n          id\n        }\n        user {\n          id\n        }\n        issue {\n          id\n          state {\n            type\n          }\n          team {\n            key\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query ConversationReplies($filter: CommentFilter, $after: String) {\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        createdAt\n        parent {\n          id\n        }\n        user {\n          id\n          name\n          app\n        }\n        reactions {\n          emoji\n          createdAt\n          user {\n            id\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"): (typeof documents)["\n  query ConversationReplies($filter: CommentFilter, $after: String) {\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        createdAt\n        parent {\n          id\n        }\n        user {\n          id\n          name\n          app\n        }\n        reactions {\n          emoji\n          createdAt\n          user {\n            id\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query ConversationRecordings($filter: CommentFilter, $after: String) {\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        body\n        user {\n          id\n        }\n        issue {\n          id\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"): (typeof documents)["\n  query ConversationRecordings($filter: CommentFilter, $after: String) {\n    comments(filter: $filter, first: 100, after: $after) {\n      nodes {\n        body\n        user {\n          id\n        }\n        issue {\n          id\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query ConversationRequests($filter: CustomerNeedFilter, $after: String) {\n    customerNeeds(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        issue {\n          state {\n            type\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"): (typeof documents)["\n  query ConversationRequests($filter: CustomerNeedFilter, $after: String) {\n    customerNeeds(filter: $filter, first: 100, after: $after) {\n      nodes {\n        id\n        body\n        issue {\n          state {\n            type\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query ConversationAnswerExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"): (typeof documents)["\n  query ConversationAnswerExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation ConversationAnswerCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation ConversationAnswerCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query PortalCustomer($filter: CustomerFilter) {\n    customers(filter: $filter, first: 1) {\n      nodes {\n        id\n        name\n      }\n    }\n  }\n"): (typeof documents)["\n  query PortalCustomer($filter: CustomerFilter) {\n    customers(filter: $filter, first: 1) {\n      nodes {\n        id\n        name\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation PortalCustomerUpsert($input: CustomerUpsertInput!) {\n    customerUpsert(input: $input) {\n      success\n      customer {\n        id\n      }\n    }\n  }\n"): (typeof documents)["\n  mutation PortalCustomerUpsert($input: CustomerUpsertInput!) {\n    customerUpsert(input: $input) {\n      success\n      customer {\n        id\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation PortalCustomerName($id: String!, $input: CustomerUpdateInput!) {\n    customerUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation PortalCustomerName($id: String!, $input: CustomerUpdateInput!) {\n    customerUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query BoardIssues($filter: IssueFilter, $after: String) {\n    issues(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        title\n        state {\n          type\n        }\n        needs(first: 50) {\n          nodes {\n            priority\n          }\n          pageInfo {\n            hasNextPage\n            endCursor\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"): (typeof documents)["\n  query BoardIssues($filter: IssueFilter, $after: String) {\n    issues(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        title\n        state {\n          type\n        }\n        needs(first: 50) {\n          nodes {\n            priority\n          }\n          pageInfo {\n            hasNextPage\n            endCursor\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query BoardProjects($filter: ProjectFilter, $after: String) {\n    projects(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        name\n        status {\n          type\n        }\n        needs(first: 50) {\n          nodes {\n            priority\n          }\n          pageInfo {\n            hasNextPage\n            endCursor\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"): (typeof documents)["\n  query BoardProjects($filter: ProjectFilter, $after: String) {\n    projects(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        name\n        status {\n          type\n        }\n        needs(first: 50) {\n          nodes {\n            priority\n          }\n          pageInfo {\n            hasNextPage\n            endCursor\n          }\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query IssueNeeds($id: String!, $after: String) {\n    issue(id: $id) {\n      needs(first: 250, after: $after) {\n        nodes {\n          priority\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n"): (typeof documents)["\n  query IssueNeeds($id: String!, $after: String) {\n    issue(id: $id) {\n      needs(first: 250, after: $after) {\n        nodes {\n          priority\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query ProjectNeeds($id: String!, $after: String) {\n    project(id: $id) {\n      needs(first: 250, after: $after) {\n        nodes {\n          priority\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n"): (typeof documents)["\n  query ProjectNeeds($id: String!, $after: String) {\n    project(id: $id) {\n      needs(first: 250, after: $after) {\n        nodes {\n          priority\n        }\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query PublicItem($issues: IssueFilter, $projects: ProjectFilter) {\n    issues(filter: $issues, first: 1) {\n      nodes {\n        id\n        title\n        state {\n          type\n        }\n      }\n    }\n    projects(filter: $projects, first: 1) {\n      nodes {\n        id\n        name\n        status {\n          type\n        }\n      }\n    }\n  }\n"): (typeof documents)["\n  query PublicItem($issues: IssueFilter, $projects: ProjectFilter) {\n    issues(filter: $issues, first: 1) {\n      nodes {\n        id\n        title\n        state {\n          type\n        }\n      }\n    }\n    projects(filter: $projects, first: 1) {\n      nodes {\n        id\n        name\n        status {\n          type\n        }\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query CustomerRequests($filter: CustomerNeedFilter, $after: String) {\n    customerNeeds(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        priority\n        body\n        issue {\n          id\n        }\n        originalIssue {\n          id\n        }\n        project {\n          id\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"): (typeof documents)["\n  query CustomerRequests($filter: CustomerNeedFilter, $after: String) {\n    customerNeeds(filter: $filter, first: 50, after: $after) {\n      nodes {\n        id\n        priority\n        body\n        issue {\n          id\n        }\n        originalIssue {\n          id\n        }\n        project {\n          id\n        }\n      }\n      pageInfo {\n        hasNextPage\n        endCursor\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation RequestCreate($input: CustomerNeedCreateInput!) {\n    customerNeedCreate(input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation RequestCreate($input: CustomerNeedCreateInput!) {\n    customerNeedCreate(input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation RequestUpdate($id: String!, $input: CustomerNeedUpdateInput!) {\n    customerNeedUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation RequestUpdate($id: String!, $input: CustomerNeedUpdateInput!) {\n    customerNeedUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation RequestDelete($id: String!) {\n    customerNeedDelete(id: $id) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation RequestDelete($id: String!) {\n    customerNeedDelete(id: $id) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query PortalTeam($filter: TeamFilter) {\n    teams(first: 1, filter: $filter) {\n      nodes {\n        id\n        triageEnabled\n        triageIssueState {\n          id\n        }\n        defaultIssueState {\n          id\n        }\n      }\n    }\n  }\n"): (typeof documents)["\n  query PortalTeam($filter: TeamFilter) {\n    teams(first: 1, filter: $filter) {\n      nodes {\n        id\n        triageEnabled\n        triageIssueState {\n          id\n        }\n        defaultIssueState {\n          id\n        }\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation UploadTicket($contentType: String!, $filename: String!, $size: Int!) {\n    fileUpload(contentType: $contentType, filename: $filename, size: $size) {\n      success\n      uploadFile {\n        uploadUrl\n        assetUrl\n        headers {\n          key\n          value\n        }\n      }\n    }\n  }\n"): (typeof documents)["\n  mutation UploadTicket($contentType: String!, $filename: String!, $size: Int!) {\n    fileUpload(contentType: $contentType, filename: $filename, size: $size) {\n      success\n      uploadFile {\n        uploadUrl\n        assetUrl\n        headers {\n          key\n          value\n        }\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query PortalLabels($issueFilter: IssueLabelFilter, $projectFilter: ProjectLabelFilter) {\n    issueLabels(first: 1, filter: $issueFilter) {\n      nodes {\n        id\n      }\n    }\n    projectLabels(first: 1, filter: $projectFilter) {\n      nodes {\n        id\n      }\n    }\n  }\n"): (typeof documents)["\n  query PortalLabels($issueFilter: IssueLabelFilter, $projectFilter: ProjectLabelFilter) {\n    issueLabels(first: 1, filter: $issueFilter) {\n      nodes {\n        id\n      }\n    }\n    projectLabels(first: 1, filter: $projectFilter) {\n      nodes {\n        id\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation PortalProjectLabelCreate($input: ProjectLabelCreateInput!) {\n    projectLabelCreate(input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation PortalProjectLabelCreate($input: ProjectLabelCreateInput!) {\n    projectLabelCreate(input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation PortalIssueLabelCreate($input: IssueLabelCreateInput!) {\n    issueLabelCreate(input: $input) {\n      success\n      issueLabel {\n        id\n      }\n    }\n  }\n"): (typeof documents)["\n  mutation PortalIssueLabelCreate($input: IssueLabelCreateInput!) {\n    issueLabelCreate(input: $input) {\n      success\n      issueLabel {\n        id\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query FeedbackIssue($filter: IssueFilter) {\n    issues(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"): (typeof documents)["\n  query FeedbackIssue($filter: IssueFilter) {\n    issues(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query FeedbackRequest($filter: CustomerNeedFilter) {\n    customerNeeds(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"): (typeof documents)["\n  query FeedbackRequest($filter: CustomerNeedFilter) {\n    customerNeeds(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation FeedbackIssueCreate($input: IssueCreateInput!) {\n    issueCreate(input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation FeedbackIssueCreate($input: IssueCreateInput!) {\n    issueCreate(input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation FeedbackRequestCreate($input: CustomerNeedCreateInput!) {\n    customerNeedCreate(input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation FeedbackRequestCreate($input: CustomerNeedCreateInput!) {\n    customerNeedCreate(input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query ReplyComment($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 1) {\n      nodes {\n        body\n        createdAt\n        editedAt\n        parent {\n          id\n          body\n          user {\n            id\n          }\n          parent {\n            id\n          }\n        }\n        user {\n          id\n          name\n          app\n          active\n          guest\n        }\n        botActor {\n          id\n        }\n        externalUser {\n          id\n        }\n        onBehalfOf {\n          id\n        }\n        reactions {\n          emoji\n          user {\n            id\n          }\n        }\n        issue {\n          id\n          team {\n            key\n          }\n        }\n      }\n    }\n  }\n"): (typeof documents)["\n  query ReplyComment($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 1) {\n      nodes {\n        body\n        createdAt\n        editedAt\n        parent {\n          id\n          body\n          user {\n            id\n          }\n          parent {\n            id\n          }\n        }\n        user {\n          id\n          name\n          app\n          active\n          guest\n        }\n        botActor {\n          id\n        }\n        externalUser {\n          id\n        }\n        onBehalfOf {\n          id\n        }\n        reactions {\n          emoji\n          user {\n            id\n          }\n        }\n        issue {\n          id\n          team {\n            key\n          }\n        }\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query MessageRequest($filter: CustomerNeedFilter) {\n    customerNeeds(filter: $filter, first: 1) {\n      nodes {\n        body\n      }\n    }\n  }\n"): (typeof documents)["\n  query MessageRequest($filter: CustomerNeedFilter) {\n    customerNeeds(filter: $filter, first: 1) {\n      nodes {\n        body\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation ReplyReaction($input: ReactionCreateInput!) {\n    reactionCreate(input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation ReplyReaction($input: ReactionCreateInput!) {\n    reactionCreate(input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation ReplyNote($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation ReplyNote($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query ReplyNoteExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"): (typeof documents)["\n  query ReplyNoteExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query AnswerThread($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 1) {\n      nodes {\n        body\n        parent {\n          id\n        }\n        user {\n          id\n        }\n        issue {\n          id\n          team {\n            key\n          }\n        }\n      }\n    }\n  }\n"): (typeof documents)["\n  query AnswerThread($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 1) {\n      nodes {\n        body\n        parent {\n          id\n        }\n        user {\n          id\n        }\n        issue {\n          id\n          team {\n            key\n          }\n        }\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query AnswerExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"): (typeof documents)["\n  query AnswerExists($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation AnswerCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation AnswerCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query ThreadLookup($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 50) {\n      nodes {\n        id\n        body\n        user {\n          id\n        }\n      }\n    }\n  }\n"): (typeof documents)["\n  query ThreadLookup($filter: CommentFilter) {\n    viewer {\n      id\n    }\n    comments(filter: $filter, first: 50) {\n      nodes {\n        id\n        body\n        user {\n          id\n        }\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query ThreadReplies($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"): (typeof documents)["\n  query ThreadReplies($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation ThreadCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation ThreadCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation ThreadUpdate($id: String!, $input: CommentUpdateInput!) {\n    commentUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation ThreadUpdate($id: String!, $input: CommentUpdateInput!) {\n    commentUpdate(id: $id, input: $input) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation ThreadDelete($id: String!) {\n    commentDelete(id: $id) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation ThreadDelete($id: String!) {\n    commentDelete(id: $id) {\n      success\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query VideoTarget($filter: IssueFilter) {\n    issues(filter: $filter, first: 1) {\n      nodes {\n        createdAt\n      }\n    }\n  }\n"): (typeof documents)["\n  query VideoTarget($filter: IssueFilter) {\n    issues(filter: $filter, first: 1) {\n      nodes {\n        createdAt\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  query VideoComment($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"): (typeof documents)["\n  query VideoComment($filter: CommentFilter) {\n    comments(filter: $filter, first: 1, includeArchived: true) {\n      nodes {\n        id\n      }\n    }\n  }\n"];
/**
 * The graphql function is used to parse GraphQL queries into a document that can be used by GraphQL clients.
 */
export function graphql(source: "\n  mutation VideoCommentCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n"): (typeof documents)["\n  mutation VideoCommentCreate($input: CommentCreateInput!) {\n    commentCreate(input: $input) {\n      success\n    }\n  }\n"];

export function graphql(source: string) {
  return (documents as any)[source] ?? {};
}

export type DocumentType<TDocumentNode extends DocumentNode<any, any>> = TDocumentNode extends DocumentNode<  infer TType,  any>  ? TType  : never;