const pending = new Set;
export const trackFinalWrite = (write) => {
  const settled = write.catch(() => {
    return;
  }).finally(() => {
    pending.delete(settled);
  });
  pending.add(settled);
};
const finalWritesSettled = async () => {
  await Promise.all([...pending]);
};
