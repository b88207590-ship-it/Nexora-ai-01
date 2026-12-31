import type { PublicAgentTask } from '../agent/types.ts';
import type { KnowledgeEntryRecord, LearnedSkillRecord, ProjectMemoryRecord } from '../brain/brainEngine.ts';

export interface KnowledgeGraphNode {
  id: string;
  type: 'project' | 'knowledge' | 'skill' | 'task' | 'tag';
  label: string;
  status?: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeGraphEdge {
  from: string;
  to: string;
  relation: 'tagged' | 'related_topic' | 'derived_from_task';
  weight: number;
}

export interface PersonalKnowledgeGraph {
  generatedAt: string;
  nodeCount: number;
  edgeCount: number;
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
}

function normalizeTokenSet(raw: string): Set<string> {
  return new Set(
    raw
      .toLowerCase()
      .split(/[^a-z0-9\u0C00-\u0C7F]+/)
      .filter((t) => t.length >= 4),
  );
}

/**
 * Constructs a Personal Knowledge Graph from an owner's real stored projects,
 * knowledge entries, learned skills, and autonomous tasks.
 */
export function buildPersonalKnowledgeGraph(input: {
  projects: ProjectMemoryRecord[];
  knowledge: KnowledgeEntryRecord[];
  skills: LearnedSkillRecord[];
  tasks: PublicAgentTask[];
}): PersonalKnowledgeGraph {
  const nodes: KnowledgeGraphNode[] = [];
  const edges: KnowledgeGraphEdge[] = [];
  const tagNodeIds = new Map<string, string>();
  const tokenIndex = new Map<string, Set<string>>();

  const addNode = (node: KnowledgeGraphNode, textForLinks?: string) => {
    nodes.push(node);
    if (textForLinks) {
      tokenIndex.set(node.id, normalizeTokenSet(textForLinks));
    }
  };

  for (const p of input.projects) {
    addNode(
      {
        id: `project:${p.id}`,
        type: 'project',
        label: p.title,
        status: p.status,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      },
      `${p.title} ${p.summary}`,
    );
  }

  for (const t of input.tasks) {
    addNode(
      {
        id: `task:${t.id}`,
        type: 'task',
        label: t.goal.slice(0, 80),
        status: t.status,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      },
      t.goal,
    );
  }

  for (const k of input.knowledge) {
    const kNodeId = `knowledge:${k.id}`;
    addNode(
      {
        id: kNodeId,
        type: 'knowledge',
        label: k.title,
        status: k.verificationStatus,
        createdAt: k.createdAt,
        updatedAt: k.updatedAt,
      },
      `${k.title} ${k.category} ${k.tags.join(' ')}`,
    );

    if (k.sourceTaskId && nodes.some((n) => n.id === `task:${k.sourceTaskId}`)) {
      edges.push({
        from: kNodeId,
        to: `task:${k.sourceTaskId}`,
        relation: 'derived_from_task',
        weight: 1,
      });
    }

    for (const rawTag of k.tags || []) {
      const normalized = rawTag.trim().toLowerCase();
      if (!normalized) continue;
      let tagId = tagNodeIds.get(normalized);
      if (!tagId) {
        tagId = `tag:${normalized}`;
        tagNodeIds.set(normalized, tagId);
        nodes.push({
          id: tagId,
          type: 'tag',
          label: `#${normalized}`,
          createdAt: k.createdAt,
          updatedAt: k.updatedAt,
        });
      }
      edges.push({ from: kNodeId, to: tagId, relation: 'tagged', weight: 1 });
    }
  }

  for (const s of input.skills) {
    addNode(
      {
        id: `skill:${s.id}`,
        type: 'skill',
        label: s.name,
        status: s.enabled ? s.trustLevel : 'disabled',
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      },
      `${s.name} ${s.triggerPattern}`,
    );
  }

  // Link primary entities (project/knowledge/skill/task) sharing >= 2 significant terms
  const linkableIds = [...tokenIndex.keys()];
  const edgeLimit = 120;
  for (let i = 0; i < linkableIds.length && edges.length < edgeLimit; i += 1) {
    const idA = linkableIds[i];
    const setA = tokenIndex.get(idA)!;
    if (setA.size === 0) continue;
    for (let j = i + 1; j < linkableIds.length && edges.length < edgeLimit; j += 1) {
      const idB = linkableIds[j];
      const setB = tokenIndex.get(idB)!;
      if (setB.size === 0) continue;
      let overlap = 0;
      for (const tok of setA) {
        if (setB.has(tok)) overlap += 1;
      }
      if (overlap >= 2) {
        edges.push({
          from: idA,
          to: idB,
          relation: 'related_topic',
          weight: Number(Math.min(1, overlap / 4).toFixed(2)),
        });
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes,
    edges,
  };
}

// ---------- Time Travel Memory ----------

export interface TimeTravelSnapshot {
  asOf: string;
  validDate: boolean;
  counts: {
    projects: number;
    knowledge: number;
    skills: number;
    tasks: number;
  };
  timeline: Array<{
    id: string;
    type: 'project' | 'knowledge' | 'skill' | 'task';
    title: string;
    status: string;
    createdAt: string;
    updatedAt: string;
  }>;
}

/**
 * Reconstructs an owner's memory state as of any past (or current) ISO timestamp.
 */
export function queryTimeTravelMemory(input: {
  projects: ProjectMemoryRecord[];
  knowledge: KnowledgeEntryRecord[];
  skills: LearnedSkillRecord[];
  tasks: PublicAgentTask[];
  asOfIso?: string;
}): TimeTravelSnapshot {
  const parsedMs = input.asOfIso ? Date.parse(input.asOfIso) : Date.now();
  const validDate = !input.asOfIso || Number.isFinite(parsedMs);
  const cutoffMs = validDate && Number.isFinite(parsedMs) ? parsedMs : Date.now();

  const onOrBefore = (iso: string) => {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms <= cutoffMs : false;
  };

  const projects = input.projects.filter((p) => onOrBefore(p.createdAt));
  const knowledge = input.knowledge.filter((k) => onOrBefore(k.createdAt));
  const skills = input.skills.filter((s) => onOrBefore(s.createdAt));
  const tasks = input.tasks.filter((t) => onOrBefore(t.createdAt));

  const timeline: TimeTravelSnapshot['timeline'] = [
    ...projects.map((p) => ({
      id: p.id,
      type: 'project' as const,
      title: p.title,
      status: p.status,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    })),
    ...knowledge.map((k) => ({
      id: k.id,
      type: 'knowledge' as const,
      title: k.title,
      status: k.verificationStatus,
      createdAt: k.createdAt,
      updatedAt: k.updatedAt,
    })),
    ...skills.map((s) => ({
      id: s.id,
      type: 'skill' as const,
      title: s.name,
      status: s.enabled ? s.trustLevel : 'disabled',
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    })),
    ...tasks.map((t) => ({
      id: t.id,
      type: 'task' as const,
      title: t.goal.slice(0, 120),
      status: t.status,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    })),
  ].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  return {
    asOf: new Date(cutoffMs).toISOString(),
    validDate,
    counts: {
      projects: projects.length,
      knowledge: knowledge.length,
      skills: skills.length,
      tasks: tasks.length,
    },
    timeline: timeline.slice(0, 100),
  };
}
