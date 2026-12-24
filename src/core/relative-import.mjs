// Native ESM drops the parent's query when resolving a relative import. Forward the Pi
// activation ID through the bridge's local imports so a reload sees one complete revision.
export function relativeImports(parentUrl) {
  const activation = new URL(parentUrl).searchParams.get('fleetReload');
  return (specifier) => {
    const child = new URL(specifier, parentUrl);
    if (activation !== null) child.searchParams.set('fleetReload', activation);
    return import(child.href);
  };
}
