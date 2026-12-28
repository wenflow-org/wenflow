/** Learning 域访问 Topic Pack 域的单一桥接入口（避免多文件散落耦合 topic-pack 域）。 */
export {
  formatTopicAtlasForPrompt,
  getOrBuildTopicPackAtlas,
  resolveEntryTopicPack,
  resolveTopicPackForValidation,
  resolveTopicPackMaterialIds,
  topicOwnerKey,
  type TopicScopeDeclaration,
} from '../topic-pack/topic-pack.service';
