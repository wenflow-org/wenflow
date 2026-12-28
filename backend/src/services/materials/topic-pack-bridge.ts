/**
 * Materials 域面向 Topic Pack 域的单一外观（Facade）。
 * 收口专题包对资料解析、存储、语义索引、摘要与引用统计的跨域入口，避免多文件散落耦合。
 */
export { MAX_UPLOAD_BYTES, parseDocument } from './document-parser';
export {
  archiveMaterial,
  deleteMaterial,
  listMaterials,
  materialDirCandidates,
  materialPrimaryDir,
  purgeOwnerMaterials,
  readMaterial,
  readMaterialFromOwners,
  readRecord,
  readRecordFromOwners,
  writeMaterial,
  type MaterialRecord,
} from './material-store';
export { isVectorIndexFresh, readVectorIndex } from './material-vector-store';
export {
  ensureMaterialVectorIndex,
  isMaterialSemanticEnabled,
  warmMaterialVectorIndex,
} from './material-semantic.service';
export { getOrGenerateMaterialBrief } from './path-material-brief.service';
export { extractMaterialUsageFromTemplate } from './material-usage.service';
