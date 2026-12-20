export function countItems(items = []) {
  const out = {};
  for (const item of items || []) {
    if (!item?.name) continue;
    const count = Number(item.count ?? 1);
    if (!Number.isFinite(count) || count <= 0) continue;
    out[item.name] = (out[item.name] || 0) + count;
  }
  return sortCounts(out);
}

export function normalizeCounts(input = {}) {
  if (Array.isArray(input)) return countItems(input);
  if (input instanceof Map) return normalizeCounts(Object.fromEntries(input.entries()));
  const out = {};
  for (const [name, rawCount] of Object.entries(input || {})) {
    const count = Number(rawCount);
    if (!name || !Number.isFinite(count) || count <= 0) continue;
    out[name] = (out[name] || 0) + count;
  }
  return sortCounts(out);
}

export function mergeCounts(...inputs) {
  const out = {};
  for (const input of inputs) {
    const counts = normalizeCounts(input);
    for (const [name, count] of Object.entries(counts)) out[name] = (out[name] || 0) + count;
  }
  return sortCounts(out);
}

export function missingItems(requirements, available) {
  const required = normalizeCounts(requirements);
  const have = normalizeCounts(available);
  const missing = {};
  for (const [name, count] of Object.entries(required)) {
    const short = count - (have[name] || 0);
    if (short > 0) missing[name] = short;
  }
  return sortCounts(missing);
}

export function canSatisfy(requirements, available) {
  const required = normalizeCounts(requirements);
  const have = normalizeCounts(available);
  const missing = missingItems(required, have);
  return {
    ok: Object.keys(missing).length === 0,
    required,
    available: have,
    missing,
  };
}

export function findNearestStorageWithItem(storages, itemName, from, opts = {}) {
  if (!itemName || !from) return null;
  const maxDistance = opts.maxDistance ?? Infinity;
  return (storages || [])
    .map((storage, index) => storageHit(storage, itemName, from, index))
    .filter((hit) => hit && hit.count > 0 && hit.distance <= maxDistance)
    .sort((a, b) => a.distance - b.distance || a.storageId.localeCompare(b.storageId))[0] || null;
}

export function planMaterialFulfillment({ requirements, inventory = {}, storages = [], from = null } = {}) {
  const required = normalizeCounts(requirements);
  const inventoryCounts = normalizeCounts(inventory);
  const missingAfterInventory = missingItems(required, inventoryCounts);
  const withdrawals = [];
  const stillMissing = {};

  for (const [name, needed] of Object.entries(missingAfterInventory)) {
    let remaining = needed;
    const hits = (storages || [])
      .map((storage, index) => storageHit(storage, name, from, index))
      .filter((hit) => hit && hit.count > 0)
      .sort((a, b) => a.distance - b.distance || a.storageId.localeCompare(b.storageId));

    for (const hit of hits) {
      if (remaining <= 0) break;
      const count = Math.min(remaining, hit.count);
      withdrawals.push({
        storageId: hit.storageId,
        item: name,
        count,
        position: hit.position,
        distance: hit.distance,
      });
      remaining -= count;
    }
    if (remaining > 0) stillMissing[name] = remaining;
  }

  return {
    ok: Object.keys(stillMissing).length === 0,
    required,
    inventory: inventoryCounts,
    missingAfterInventory,
    withdrawals,
    stillMissing: sortCounts(stillMissing),
  };
}

export function recipeOutput(recipe, registry = null) {
  const result = recipe?.result || recipe?.out || recipe?.output;
  if (!result) return null;
  const parsed = parseIngredient(result, registry, { allowNegative: false });
  return parsed[0] || null;
}

export function recipeRequirements(recipe, registry = null) {
  // A net delta can hide a required input, e.g. duplicating a smithing template.
  if (Array.isArray(recipe?.inShape)) {
    const shape = recipe.inShape.flat().flatMap((entry) => parseIngredient(entry, registry));
    if (shape.length) return countItems(shape);
  }
  const deltaIngredients = [];
  if (Array.isArray(recipe?.delta)) {
    for (const entry of recipe.delta) {
      if (Number(entry?.count ?? 0) >= 0) continue;
      const parsed = parseIngredient(entry, registry, { allowNegative: true });
      for (const item of parsed) if (item.count > 0) deltaIngredients.push(item);
    }
  }
  if (deltaIngredients.length > 0) return countItems(deltaIngredients);

  const ingredients = Array.isArray(recipe?.ingredients) ? recipe.ingredients : [];
  return countItems(ingredients.flatMap((entry) => parseIngredient(entry, registry)));
}

export function buildRecipeBook(recipes, registry = null) {
  const book = {};
  const source = recipes ?? registry?.recipes ?? [];
  for (const recipe of Array.isArray(source) ? source : Object.values(source).flat()) {
    const out = recipeOutput(recipe, registry);
    if (!out?.name) continue;
    if (!book[out.name]) book[out.name] = [];
    book[out.name].push(recipe);
  }
  for (const name of Object.keys(book)) {
    book[name].sort((a, b) => recipeSortKey(a, registry).localeCompare(recipeSortKey(b, registry)));
  }
  return book;
}

// Live crafting counts recipe executions. Offline plans instead specify the
// number of output items, so each alternative may require a different batch.
export function selectRecipeForInventory(recipes, registry, inventory, craftCount = 1) {
  if (!Array.isArray(recipes) || !recipes.length) return null;
  const count = Number(craftCount);
  const times = Number.isFinite(count) && count > 0 ? count : 1;
  return rankRecipes(recipes, registry, normalizeCounts(inventory), () => times)[0].recipe;
}

function rankRecipes(recipes, registry, available, runs) {
  return recipes.map((recipe) => {
    const output = recipeOutput(recipe, registry);
    const inputs = recipeRequirements(recipe, registry);
    const times = runs(output?.count || 1, inputs);
    const requires = multiplyCounts(inputs, times);
    let unmet = 0;
    let directMissing = 0;
    let directAvailable = 0;
    for (const [name, required] of Object.entries(requires)) {
      const used = Math.min(required, available[name] || 0);
      directAvailable += used;
      const deficit = required - used;
      directMissing += deficit;
      unmet += Math.max(0, deficit - plankSupport(name, available));
    }
    return {
      recipe, inputs, times, requires, count: (output?.count || 1) * times,
      unmet, directMissing, directAvailable,
      stickYield: output?.name === 'stick' ? output.count : 0,
      key: recipeSortKey(recipe, registry),
    };
  }).sort((a, b) =>
    a.unmet - b.unmet
    || a.directMissing - b.directMissing
    || b.directAvailable - a.directAvailable
    || b.stickYield - a.stickYield
    || a.key.localeCompare(b.key)
  );
}

function plankSupport(name, available) {
  if (!name.endsWith('_planks')) return 0;
  const base = name.slice(0, -'_planks'.length);
  const sources = base === 'crimson' || base === 'warped' ? ['stem', 'hyphae'] : ['log', 'wood'];
  return sources.reduce((sum, type) => sum + (available[`${base}_${type}`] || 0) * 4, 0);
}

export function expandCraftingPlan(target, opts = {}) {
  const inventory = normalizeCounts(opts.inventory);
  const registry = opts.registry || null;
  const book = opts.recipeBook || buildRecipeBook(opts.recipes, registry);
  const maxDepth = opts.maxDepth ?? 8;
  const count = target.count ?? 1;
  const start = { available: inventory, missing: {}, steps: [], shortage: 0 };
  let budget;
  let best;
  let limited = false;

  // Search feasible branches first. Only price shortages when none succeeds,
  // so an unavailable ingredient can prune an entire subtree in the first pass.
  for (const allowMissing of [false, true]) {
    budget = opts.maxBranches ?? 4096;
    for (const plan of supply(start, target.name, count, [], allowMissing)) {
      if (!best || plan.shortage < best.shortage) best = plan;
      if (!best.shortage) break;
    }
    if (best) break;
  }

  // A very small search budget can cut off even the first partial route.
  if (!best) {
    const deficit = count - (inventory[target.name] || 0);
    best = { ...start, available: { ...inventory, [target.name]: 0 }, missing: { [target.name]: deficit }, shortage: deficit };
  }
  return {
    ok: !best.shortage,
    target: { name: target.name, count },
    inventory,
    craftPlan: best.steps,
    missing: sortCounts(best.missing),
    remaining: sortCounts(best.available),
    ...(limited ? { limited: true } : {}),
  };

  function* supply(state, name, required, path, allowMissing) {
    const have = state.available[name] || 0;
    const available = { ...state.available, [name]: Math.max(0, have - required) };
    const deficit = required - have;
    if (deficit <= 0) {
      yield { ...state, available };
      return;
    }
    if (path.includes(name)) {
      if (allowMissing) yield { cycle: name };
      return;
    }

    const recipes = path.length < maxDepth ? book[name] : null;
    const choices = rankRecipes(recipes || [], registry, available, (output, inputs) =>
      Math.ceil(deficit / Math.max(1, output - (inputs[name] || 0))));
    let expanded = false;
    for (const { inputs, times, requires, count: produced, key } of choices) {
      // A template is both an input and an output. Reuse the original seed
      // across runs and charge only the net gain against the target.
      const seed = inputs[name] || 0;
      const gain = produced - seed * times;
      if (seed > have || gain <= 0) continue;
      budget -= seed ? times : 1;
      if (budget < 0) {
        limited = true;
        return;
      }
      const costs = Object.entries(requires).filter(([item]) => item !== name);
      for (const next of consume({ ...state, available }, costs, 0, [...path, name], allowMissing)) {
        // Unwind reversible conversions to the first demand or partial stack.
        if (next.cycle) {
          if (next.cycle !== name && !have) {
            expanded = true;
            yield next;
          }
          continue;
        }
        expanded = true;
        const steps = [...next.steps];
        if (seed) {
          for (let run = 0; run < times; run++) {
            steps.push({ item: name, count: produced / times, times: 1, requires: inputs, recipe: key });
          }
        } else {
          steps.push({ item: name, count: produced, times, requires, recipe: key });
        }
        const remaining = { ...next.available, [name]: (next.available[name] || 0) + gain - deficit };
        yield { ...next, available: remaining, steps };
      }
      // Part of a batch may already be craftable, e.g. two kinds of planks
      // for eight sticks. Spend those inputs before choosing the next recipe.
      if (!seed && times > 1 && !allowMissing) {
        const runs = Math.min(...Object.entries(inputs).map(([item, amount]) =>
          Math.floor((available[item] || 0) / amount)));
        if (runs > 0 && runs < times) {
          const requires = multiplyCounts(inputs, runs);
          const rest = { ...available };
          for (const [item, amount] of Object.entries(requires)) rest[item] -= amount;
          const step = { item: name, count: produced / times * runs, times: runs, requires, recipe: key };
          const partial = { ...state, available: rest, steps: [...state.steps, step] };
          yield* supply(partial, name, deficit - step.count, path, allowMissing);
        }
      }
    }
    if (allowMissing && !expanded) {
      const missing = { ...state.missing, [name]: (state.missing[name] || 0) + deficit };
      yield { ...state, available, missing, shortage: state.shortage + deficit };
    }
  }

  // Keep earlier choices open until all siblings have used the same stock.
  function* consume(state, inputs, index, path, allowMissing) {
    if (index === inputs.length) {
      yield state;
      return;
    }
    const [name, required] = inputs[index];
    for (const next of supply(state, name, required, path, allowMissing)) {
      if (next.cycle) yield next;
      else yield* consume(next, inputs, index + 1, path, allowMissing);
    }
  }
}

const TOOL_TIERS = Object.freeze({
  wooden: 1,
  gold: 1.5,
  golden: 1.5,
  stone: 2,
  copper: 2.5,
  iron: 3,
  diamond: 4,
  netherite: 5,
});

const TOOL_KINDS = Object.freeze(['pickaxe', 'axe', 'shovel', 'hoe', 'sword', 'shears']);

export const DEFAULT_FUEL_TICKS = Object.freeze({
  coal: 1600,
  charcoal: 1600,
  coal_block: 16000,
  blaze_rod: 2400,
  dried_kelp_block: 4000,
  lava_bucket: 20000,
  stick: 100,
  bamboo: 50,
  scaffolding: 50,
  bowl: 100,
});

const FUEL_SUFFIX_TICKS = Object.freeze([
  ['_planks', 300],
  ['_log', 300],
  ['_wood', 300],
  ['_stem', 300],
  ['_hyphae', 300],
  ['_sapling', 100],
  ['_boat', 1200],
  ['_chest_boat', 1200],
]);

export function toolRequirementsForBlock(blockName, registry = null) {
  const block = typeof blockName === 'string' ? registry?.blocksByName?.[blockName] : blockName;
  if (!block?.name) {
    return { ok: false, reason: `unknown block "${String(blockName)}"` };
  }
  const harvestTools = Object.keys(block.harvestTools || {})
    .map((id) => itemNameForId(registry, Number(id)))
    .filter(Boolean)
    .sort(toolNameCompare);
  const toolKind = inferToolKind(block, harvestTools);

  return {
    ok: true,
    block: block.name,
    material: block.material || null,
    hardness: block.hardness ?? null,
    toolKind,
    requiresTool: harvestTools.length > 0,
    harvestTools,
  };
}

export function planToolForBlock(blockName, available = {}, registry = null) {
  const requirements = toolRequirementsForBlock(blockName, registry);
  if (!requirements.ok) return { ok: false, reason: requirements.reason, requirements };
  const inventory = normalizeCounts(available);
  const usableTools = requirements.harvestTools.filter((name) => (inventory[name] || 0) > 0);
  const selectedTool = usableTools.slice().sort(toolNameCompare).at(-1) || null;
  const canHarvest = !requirements.requiresTool || usableTools.length > 0;

  return {
    ok: canHarvest,
    canHarvest,
    block: requirements.block,
    toolKind: requirements.toolKind,
    selectedTool,
    usableTools,
    missingTools: canHarvest ? [] : requirements.harvestTools,
    requirements,
    inventory,
  };
}

export function fuelTicksForItem(name, fuelTicks = DEFAULT_FUEL_TICKS) {
  if (!name) return 0;
  if (fuelTicks[name]) return fuelTicks[name];
  for (const [suffix, ticks] of FUEL_SUFFIX_TICKS) {
    if (name.endsWith(suffix)) return ticks;
  }
  return 0;
}

export function planSmeltingFuel({ itemCount, inventory = {}, fuelTicks = DEFAULT_FUEL_TICKS } = {}) {
  const count = Math.max(0, Math.ceil(Number(itemCount) || 0));
  const requiredTicks = count * 200;
  const inventoryCounts = normalizeCounts(inventory);
  const fuelOptions = Object.entries(inventoryCounts)
    .map(([name, available]) => ({ name, available, burnTicks: fuelTicksForItem(name, fuelTicks) }))
    .filter((fuel) => fuel.available > 0 && fuel.burnTicks > 0)
    .sort((a, b) => a.burnTicks - b.burnTicks || a.name.localeCompare(b.name));

  if (requiredTicks === 0) {
    return { ok: true, itemCount: count, requiredTicks, totalTicks: 0, excessTicks: 0, plan: [], missingTicks: 0 };
  }

  const maxBurn = Math.max(0, ...fuelOptions.map((fuel) => fuel.burnTicks));
  const capTicks = requiredTicks + maxBurn;
  let states = new Map([[0, { counts: {}, totalCount: 0 }]]);

  for (const fuel of fuelOptions) {
    const cappedCount = Math.min(fuel.available, Math.ceil(capTicks / fuel.burnTicks));
    for (let i = 0; i < cappedCount; i++) {
      const next = new Map(states);
      for (const [ticks, plan] of states.entries()) {
        const nextTicks = ticks + fuel.burnTicks;
        if (nextTicks > capTicks) continue;
        const candidate = {
          counts: { ...plan.counts, [fuel.name]: (plan.counts[fuel.name] || 0) + 1 },
          totalCount: plan.totalCount + 1,
        };
        const existing = next.get(nextTicks);
        if (!existing || compareFuelPlan(candidate, existing) < 0) next.set(nextTicks, candidate);
      }
      states = next;
    }
  }

  const viable = [...states.entries()]
    .filter(([ticks]) => ticks >= requiredTicks)
    .sort(([ticksA, planA], [ticksB, planB]) => (
      (ticksA - requiredTicks) - (ticksB - requiredTicks) ||
      planA.totalCount - planB.totalCount ||
      fuelPlanKey(planA).localeCompare(fuelPlanKey(planB))
    ))[0];

  if (!viable) {
    const totalTicks = fuelOptions.reduce((sum, fuel) => sum + fuel.available * fuel.burnTicks, 0);
    return {
      ok: false,
      itemCount: count,
      requiredTicks,
      totalTicks,
      excessTicks: 0,
      plan: fuelPlanRows(Object.fromEntries(fuelOptions.map((fuel) => [fuel.name, fuel.available])), fuelOptions),
      missingTicks: Math.max(0, requiredTicks - totalTicks),
    };
  }

  const [totalTicks, selected] = viable;
  return {
    ok: true,
    itemCount: count,
    requiredTicks,
    totalTicks,
    excessTicks: totalTicks - requiredTicks,
    plan: fuelPlanRows(selected.counts, fuelOptions),
    missingTicks: 0,
  };
}

function reserveInput(inventory, input, count) {
  if (!input) return inventory;
  return { ...inventory, [input]: Math.max(0, (inventory[input] || 0) - count) };
}

// A furnace with a single fuel slot needs one type that covers the whole job.
export function selectFurnaceFuel({
  inventory = {}, count = 1, input, inputCount = count, fuel, fuelTicks = DEFAULT_FUEL_TICKS,
} = {}) {
  const stock = reserveInput(normalizeCounts(inventory), input, inputCount);
  const requiredTicks = count * 200;
  if (fuel) {
    const burnTicks = fuelTicksForItem(fuel, fuelTicks);
    if (burnTicks <= 0) return { ok: false, reason: `item "${fuel}" is not supported smelting fuel` };
    const needed = Math.ceil(requiredTicks / burnTicks);
    const available = stock[fuel] || 0;
    if (available < needed) return { ok: false, reason: `missing smelt fuel ${fuel}: need ${needed}, have ${available}` };
    return { ok: true, item: fuel, count: needed, burnTicks };
  }
  const [selected] = Object.entries(stock)
    .map(([item, available]) => ({ item, available, burnTicks: fuelTicksForItem(item, fuelTicks) }))
    .filter(option => option.burnTicks > 0)
    .map(option => ({ ...option, count: Math.ceil(requiredTicks / option.burnTicks) }))
    .filter(option => option.count <= option.available)
    .sort((a, b) =>
      a.count * a.burnTicks - b.count * b.burnTicks ||
      a.count - b.count ||
      a.item.localeCompare(b.item));
  if (!selected) return { ok: false, reason: `missing smelt fuel: need ${requiredTicks} burn ticks` };
  return { ok: true, item: selected.item, count: selected.count, burnTicks: selected.burnTicks };
}

export function planSmeltingJob({ input, output = null, count = 1, inventory = {}, fuelTicks = DEFAULT_FUEL_TICKS } = {}) {
  const itemCount = Math.max(0, Math.ceil(Number(count) || 0));
  const inventoryCounts = normalizeCounts(inventory);
  const inputRequirements = input ? { [input]: itemCount } : {};
  const missingInputs = missingItems(inputRequirements, inventoryCounts);
  const fuelPlan = planSmeltingFuel({ itemCount, inventory: reserveInput(inventoryCounts, input, itemCount), fuelTicks });

  return {
    ok: Object.keys(missingInputs).length === 0 && fuelPlan.ok,
    input,
    output,
    count: itemCount,
    missingInputs,
    fuelPlan,
  };
}

function storageHit(storage, itemName, from, index) {
  const counts = normalizeCounts(storage?.items || storage?.contents || {});
  const count = counts[itemName] || 0;
  if (count <= 0) return null;
  const position = storage.position || null;
  const distance = position && from ? roundDistance(position, from) : 0;
  return {
    storage,
    storageId: String(storage.id || storage.key || `storage_${index + 1}`),
    position,
    count,
    distance,
  };
}

function inferToolKind(block, harvestTools) {
  for (const name of harvestTools) {
    const kind = toolKindFromItemName(name);
    if (kind) return kind;
  }
  const tags = String(block.material || '').split(';');
  for (const tag of tags) {
    const match = tag.match(/mineable\/(.+)$/);
    if (match) return match[1];
  }
  return null;
}

export function toolKindFromItemName(name) {
  for (const kind of TOOL_KINDS) {
    if (name === kind || name.endsWith(`_${kind}`)) return kind;
  }
  return null;
}

export function toolTier(name) {
  const prefix = String(name || '').split('_')[0];
  return TOOL_TIERS[prefix] || 0;
}

function toolNameCompare(a, b) {
  return toolKindFromItemName(a)?.localeCompare(toolKindFromItemName(b) || '') ||
    toolTier(a) - toolTier(b) ||
    String(a).localeCompare(String(b));
}

function compareFuelPlan(a, b) {
  return a.totalCount - b.totalCount || fuelPlanKey(a).localeCompare(fuelPlanKey(b));
}

function fuelPlanKey(plan) {
  return Object.entries(plan.counts || {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, count]) => `${name}:${count}`)
    .join('|');
}

function fuelPlanRows(counts, fuelOptions) {
  return Object.entries(counts || {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([item, count]) => {
      const burnTicks = fuelOptions.find((fuel) => fuel.name === item)?.burnTicks || fuelTicksForItem(item);
      return { item, count, burnTicks, totalTicks: count * burnTicks };
    });
}

function parseIngredient(entry, registry, opts = {}) {
  if (!entry) return [];
  if (Array.isArray(entry)) return entry.flatMap((part) => parseIngredient(part, registry, opts));
  if (typeof entry === 'number') {
    const name = itemNameForId(registry, entry);
    return name ? [{ name, count: 1 }] : [];
  }

  const rawCount = Number(entry.count ?? 1);
  const count = opts.allowNegative && rawCount < 0 ? Math.abs(rawCount) : rawCount;
  if (!Number.isFinite(count) || count <= 0) return [];
  const name = entry.name || itemNameForId(registry, entry.id ?? entry.type);
  return name ? [{ name, count }] : [];
}

function itemNameForId(registry, id) {
  if (id === undefined || id === null) return null;
  return registry?.items?.[id]?.name || registry?.itemsByName?.[id]?.name || null;
}

export function multiplyCounts(counts, times) {
  const out = {};
  for (const [name, count] of Object.entries(normalizeCounts(counts))) out[name] = count * times;
  return sortCounts(out);
}

function recipeSortKey(recipe, registry) {
  const output = recipeOutput(recipe, registry);
  return String(recipe?.id || recipe?.name || `${output?.name || 'unknown'}:${JSON.stringify(recipeRequirements(recipe, registry))}`);
}

function roundDistance(a, b) {
  const distance = Math.sqrt(
    (a.x - b.x) ** 2 +
    (a.y - b.y) ** 2 +
    (a.z - b.z) ** 2
  );
  return Math.round(distance * 10) / 10;
}

function sortCounts(counts) {
  return Object.fromEntries(
    Object.entries(counts || {})
      .filter(([, count]) => count > 0)
      .sort((a, b) => a[0].localeCompare(b[0]))
  );
}
