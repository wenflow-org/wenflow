import { familyHue, familyOf, type FlowChip, type StageFlow } from './dataFlow'

export type OrphanKind = 'connected' | 'write-only' | 'read-only'

export interface GlobalFieldEntry {
  stageId: string
  stageName: string
  fieldId: string
  family: string
  hue: string
  description: string
  valueType: string
  render: string
  producers: string[]
  consumers: string[]
  handoffStages: string[]
  orphanKind: OrphanKind
  isDrift: boolean
}

export interface FieldBlastRadius {
  fieldId: string
  family: string
  hue: string
  description: string
  valueType: string
  stages: Array<{ stageId: string; stageName: string; orphanKind: OrphanKind }>
  writers: Array<{ stageId: string; stepName: string }>
  handoffs: Array<{ fromStage: string; toStage: string }>
  readers: Array<{ stageId: string; stepName: string }>
  orphanKind: OrphanKind
  isDrift: boolean
}

function isChipDrift(chip: FlowChip, stageId: string, driftFieldIds: ReadonlySet<string>): boolean {
  return (
    driftFieldIds.has(`field:${stageId}/${chip.fieldId}`)
    || driftFieldIds.has(`routing:${chip.agentId}\0${chip.fieldId}`)
  )
}

export function buildGlobalFieldIndex(
  flowsByStage: Record<string, StageFlow>,
  driftFieldIds: ReadonlySet<string> = new Set(),
): GlobalFieldEntry[] {
  const result: GlobalFieldEntry[] = []

  for (const flow of Object.values(flowsByStage)) {
    const byField = new Map<
      string,
      {
        fieldId: string
        family: string
        hue: string
        description: string
        valueType: string
        render: string
        producers: Set<string>
        consumers: Set<string>
        handoffStages: Set<string>
        isDrift: boolean
      }
    >()

    const ensure = (chip: FlowChip) => {
      let item = byField.get(chip.fieldId)
      if (!item) {
        item = {
          fieldId: chip.fieldId,
          family: chip.family || familyOf(chip.fieldId),
          hue: chip.hue || familyHue(familyOf(chip.fieldId)),
          description: chip.description || '',
          valueType: chip.valueType || '',
          render: chip.render || 'visible',
          producers: new Set(),
          consumers: new Set(),
          handoffStages: new Set(),
          isDrift: false,
        }
        byField.set(chip.fieldId, item)
      }
      if (!item.description && chip.description) item.description = chip.description
      if (!item.valueType && chip.valueType) item.valueType = chip.valueType
      if (isChipDrift(chip, flow.stageId, driftFieldIds)) item.isDrift = true
      return item
    }

    for (const step of flow.steps) {
      const stepLabel = step.name || step.agentId
      for (const chip of step.outputs) {
        const item = ensure(chip)
        item.producers.add(stepLabel)
        for (const tag of chip.toTags) {
          if (tag.kind === 'stage') item.handoffStages.add(tag.label)
          else item.consumers.add(tag.label)
        }
      }
      for (const chip of step.inputs) {
        const item = ensure(chip)
        item.consumers.add(stepLabel)
      }
    }

    for (const chip of flow.entry) {
      const item = ensure(chip)
      if (flow.entryFrom) item.producers.add(`${flow.entryFrom.stageId} 阶段`)
    }

    for (const chip of flow.exit) {
      const item = ensure(chip)
      if (flow.exitTo) item.handoffStages.add(flow.exitTo.stageId)
    }

    for (const item of byField.values()) {
      const hasWriter = item.producers.size > 0
      const hasReader = item.consumers.size > 0 || item.handoffStages.size > 0
      const orphanKind: OrphanKind = hasWriter && hasReader
        ? 'connected'
        : hasWriter
          ? 'write-only'
          : 'read-only'

      result.push({
        stageId: flow.stageId,
        stageName: flow.stageName,
        fieldId: item.fieldId,
        family: item.family,
        hue: item.hue,
        description: item.description,
        valueType: item.valueType,
        render: item.render,
        producers: [...item.producers],
        consumers: [...item.consumers],
        handoffStages: [...item.handoffStages],
        orphanKind,
        isDrift: item.isDrift,
      })
    }
  }

  return result.sort(
    (a, b) => a.fieldId.localeCompare(b.fieldId) || a.stageId.localeCompare(b.stageId),
  )
}

export function searchGlobalFields(
  index: GlobalFieldEntry[],
  query: string,
  limit = 12,
): GlobalFieldEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return []

  const scored: Array<{ entry: GlobalFieldEntry; score: number }> = []
  for (const entry of index) {
    const idLower = entry.fieldId.toLowerCase()
    const familyLower = entry.family.toLowerCase()
    const stageLower = entry.stageId.toLowerCase()
    const descLower = entry.description.toLowerCase()
    const people = [...entry.producers, ...entry.consumers].join(' ').toLowerCase()

    let score = 0
    if (idLower === q) score = 100
    else if (idLower.startsWith(q)) score = 80
    else if (idLower.includes(q)) score = 60
    else if (familyLower.includes(q)) score = 45
    else if (people.includes(q) || descLower.includes(q) || stageLower.includes(q)) score = 25

    if (score > 0) scored.push({ entry, score })
  }

  return scored
    .sort((a, b) => b.score - a.score || a.entry.fieldId.localeCompare(b.entry.fieldId))
    .slice(0, limit)
    .map((item) => item.entry)
}

export function buildFieldBlastRadius(
  index: GlobalFieldEntry[],
  fieldId: string,
): FieldBlastRadius | null {
  const matches = index.filter((entry) => entry.fieldId === fieldId)
  if (!matches.length) return null

  const first = matches[0]
  const writers: Array<{ stageId: string; stepName: string }> = []
  const readers: Array<{ stageId: string; stepName: string }> = []
  const handoffs: Array<{ fromStage: string; toStage: string }> = []

  const seenWriters = new Set<string>()
  const seenReaders = new Set<string>()
  const seenHandoffs = new Set<string>()

  for (const entry of matches) {
    for (const p of entry.producers) {
      const key = `${entry.stageId}:${p}`
      if (!seenWriters.has(key)) {
        seenWriters.add(key)
        writers.push({ stageId: entry.stageId, stepName: p })
      }
    }
    for (const c of entry.consumers) {
      const key = `${entry.stageId}:${c}`
      if (!seenReaders.has(key)) {
        seenReaders.add(key)
        readers.push({ stageId: entry.stageId, stepName: c })
      }
    }
    for (const toStage of entry.handoffStages) {
      const key = `${entry.stageId}->${toStage}`
      if (!seenHandoffs.has(key)) {
        seenHandoffs.add(key)
        handoffs.push({ fromStage: entry.stageId, toStage })
      }
    }
  }

  const hasWriter = writers.length > 0
  const hasReader = readers.length > 0 || handoffs.length > 0
  const orphanKind: OrphanKind = hasWriter && hasReader
    ? 'connected'
    : hasWriter
      ? 'write-only'
      : 'read-only'

  return {
    fieldId: first.fieldId,
    family: first.family,
    hue: first.hue,
    description: matches.find((m) => m.description)?.description || '',
    valueType: matches.find((m) => m.valueType)?.valueType || '',
    stages: matches.map((m) => ({ stageId: m.stageId, stageName: m.stageName, orphanKind: m.orphanKind })),
    writers,
    handoffs,
    readers,
    orphanKind,
    isDrift: matches.some((m) => m.isDrift),
  }
}
