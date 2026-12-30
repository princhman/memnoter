import { graphql } from "../../../gql";
import type { Config } from "../config";
import type { Linear } from "./client";
import { allNodes } from "./pages";

export type ItemType = "issue" | "project";

export interface BoardItem {
  id: string;
  type: ItemType;
  title: string;
  status: string;
  votes: number;
}

// 50 items with 50 requests each stays near 3,000 of Linear's 10,000 complexity points.
const BoardIssues = graphql(`
  query BoardIssues($filter: IssueFilter, $after: String) {
    issues(filter: $filter, first: 50, after: $after) {
      nodes {
        id
        title
        state {
          type
        }
        needs(first: 50) {
          nodes {
            priority
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`);

const BoardProjects = graphql(`
  query BoardProjects($filter: ProjectFilter, $after: String) {
    projects(filter: $filter, first: 50, after: $after) {
      nodes {
        id
        name
        status {
          type
        }
        needs(first: 50) {
          nodes {
            priority
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`);

const IssueNeeds = graphql(`
  query IssueNeeds($id: String!, $after: String) {
    issue(id: $id) {
      needs(first: 250, after: $after) {
        nodes {
          priority
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`);

const ProjectNeeds = graphql(`
  query ProjectNeeds($id: String!, $after: String) {
    project(id: $id) {
      needs(first: 250, after: $after) {
        nodes {
          priority
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`);

const PublicItem = graphql(`
  query PublicItem($issues: IssueFilter, $projects: ProjectFilter) {
    issues(filter: $issues, first: 1) {
      nodes {
        id
        title
        state {
          type
        }
      }
    }
    projects(filter: $projects, first: 1) {
      nodes {
        id
        name
        status {
          type
        }
      }
    }
  }
`);

const HIDDEN = new Set(["triage", "canceled", "cancelled", "duplicate"]);
export const isShown = (status: string) => !HIDDEN.has(status);

function issueFilter({ label, teamKey }: Config) {
  return {
    labels: { name: { eq: label } },
    ...(teamKey ? { team: { key: { eq: teamKey } } } : {}),
  };
}

function projectFilter({ label, teamKey }: Config) {
  return {
    labels: { name: { eq: label } },
    ...(teamKey ? { accessibleTeams: { some: { key: { eq: teamKey } } } } : {}),
  };
}

// Bridge portals weigh an urgent request twice; email portals count people.
export function score(config: Config, needs: { priority: number }[]) {
  return config.authMode === "bridge"
    ? needs.reduce((total, need) => total + need.priority + 1, 0)
    : needs.length;
}

function needsOf(linear: Linear, type: ItemType, id: string, after: string | null) {
  return type === "issue"
    ? linear(IssueNeeds, { id, after }).then((data) => data.issue.needs)
    : linear(ProjectNeeds, { id, after }).then((data) => data.project.needs);
}

export const itemVotes = async (linear: Linear, config: Config, type: ItemType, id: string) =>
  score(config, await allNodes((after) => needsOf(linear, type, id, after)));

export async function loadBoard(linear: Linear, config: Config): Promise<BoardItem[]> {
  const issues = await allNodes((after) =>
    linear(BoardIssues, { filter: issueFilter(config), after }).then((data) => data.issues),
  );
  const projects = await allNodes((after) =>
    linear(BoardProjects, { filter: projectFilter(config), after }).then((data) => data.projects),
  );
  const rows = [
    ...issues.map((node) => ({ type: "issue" as const, id: node.id, title: node.title, status: node.state.type, needs: node.needs })),
    ...projects.map((node) => ({ type: "project" as const, id: node.id, title: node.name, status: node.status.type, needs: node.needs })),
  ].filter((row) => isShown(row.status));

  const items: BoardItem[] = [];
  for (const { type, needs, ...row } of rows) {
    const all = await allNodes((after) => needsOf(linear, type, row.id, after), needs);
    items.push({ ...row, type, votes: score(config, all) });
  }
  return items;
}

/** The item only if the public board would show it right now. */
export async function findPublicItem(linear: Linear, config: Config, id: string) {
  const data = await linear(PublicItem, {
    issues: { ...issueFilter(config), id: { eq: id } },
    projects: { ...projectFilter(config), id: { eq: id } },
  });
  const issue = data.issues.nodes[0];
  const project = data.projects.nodes[0];
  const item = issue
    ? { type: "issue" as ItemType, id: issue.id, title: issue.title, status: issue.state.type }
    : project
      ? { type: "project" as ItemType, id: project.id, title: project.name, status: project.status.type }
      : null;
  return item && isShown(item.status) ? item : null;
}
