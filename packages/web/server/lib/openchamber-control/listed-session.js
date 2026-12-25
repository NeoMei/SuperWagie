import { asNonEmptyString } from "../shared/guards.js";
import { readLead } from "../session-lead/metadata.js";
import { sessionParentId } from "../session-lineage.js";
export const isLead = (record) => sessionParentId(record) === null && readLead(record.metadata) !== null;
export const listedSession = (record, work) => {
  const session = {
    id: record.id,
    title: asNonEmptyString(record.title),
    directory: asNonEmptyString(record.location?.directory) ?? asNonEmptyString(record.directory),
    updated: record.time?.updated,
    archived: record.time?.archived,
    parentID: sessionParentId(record),
    agent: asNonEmptyString(record.agent),
    model: record.model,
    outcome: record.outcome
  };
  if (isLead(record))
    session.lead = true;
  if (work) {
    session.inWork = work.membership.isInWork(record, work.pinnedInWork);
    session.doneSuggested = work.doneHint && work.membership.isDoneSuggested(record, work.pinnedInWork);
  }
  return Object.fromEntries(Object.entries(session).filter(([, value]) => value !== undefined && value !== null));
};
export const isListedAsChild = (record) => sessionParentId(record) !== null;
