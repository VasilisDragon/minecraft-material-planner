import test from 'node:test';
import assert from 'node:assert/strict';
import mcDataLoader from 'minecraft-data';

import {
  buildRecipeBook,
  canSatisfy,
  countItems,
  expandCraftingPlan,
  findNearestStorageWithItem,
  missingItems,
  planSmeltingFuel,
  planSmeltingJob,
  planToolForBlock,
  planMaterialFulfillment,
  recipeRequirements,
  selectFurnaceFuel,
  selectRecipeForInventory,
  toolRequirementsForBlock,
} from './index.js';

const registry = mcDataLoader('1.21.4');

function item(name, count) {
  return { name, count };
}

function pos(x, y, z) {
  return { x, y, z };
}

function recipe(id, resultName, resultCount, ingredients) {
  return {
    id,
    result: { id: registry.itemsByName[resultName].id, count: resultCount },
    ingredients: ingredients.map(([name, count]) => ({ id: registry.itemsByName[name].id, count })),
  };
}

test('item counting and shortfall helpers normalize deterministic count records', () => {
  const inventory = countItems([
    item('oak_log', 2),
    item('stick', 1),
    item('oak_log', 3),
    item('air', 0),
  ]);

  assert.deepEqual(inventory, { oak_log: 5, stick: 1 });
  assert.deepEqual(missingItems({ oak_log: 6, stick: 1 }, inventory), { oak_log: 1 });
  assert.deepEqual(canSatisfy({ oak_log: 5 }, inventory), {
    ok: true,
    required: { oak_log: 5 },
    available: { oak_log: 5, stick: 1 },
    missing: {},
  });
});

test('nearest storage lookup and fulfillment plan use deterministic distance order', () => {
  const storages = [
    { id: 'far', position: pos(10, 64, 0), items: [item('oak_log', 3)] },
    { id: 'near', position: pos(2, 64, 0), items: [item('oak_log', 2), item('stick', 4)] },
  ];

  const nearest = findNearestStorageWithItem(storages, 'oak_log', pos(0, 64, 0));
  const plan = planMaterialFulfillment({
    requirements: { oak_log: 6, stick: 2 },
    inventory: [item('oak_log', 1)],
    storages,
    from: pos(0, 64, 0),
  });

  assert.equal(nearest.storageId, 'near');
  assert.equal(nearest.count, 2);
  assert.equal(nearest.distance, 2);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.missingAfterInventory, { oak_log: 5, stick: 2 });
  assert.deepEqual(plan.withdrawals.map((w) => `${w.storageId}:${w.item}:${w.count}`), [
    'near:oak_log:2',
    'far:oak_log:3',
    'near:stick:2',
  ]);
});

test('recipe requirements parse recipe ingredients and delta costs', () => {
  const plankRecipe = recipe('oak_planks_from_log', 'oak_planks', 4, [['oak_log', 1]]);
  const deltaRecipe = {
    id: 'delta_stick',
    result: { id: registry.itemsByName.stick.id, count: 4 },
    delta: [
      { id: registry.itemsByName.oak_planks.id, count: -2 },
      { id: registry.itemsByName.stick.id, count: 4 },
    ],
  };

  assert.deepEqual(recipeRequirements(plankRecipe, registry), { oak_log: 1 });
  assert.deepEqual(recipeRequirements(deltaRecipe, registry), { oak_planks: 2 });
});

test('recipe requirements do not double-count prismarine shape and delta inputs', () => {
  const ids = {
    cobblestone: registry.itemsByName.cobblestone.id,
    oak_planks: registry.itemsByName.oak_planks.id,
    stick: registry.itemsByName.stick.id,
    stone_pickaxe: registry.itemsByName.stone_pickaxe.id,
  };
  const empty = { id: -1, count: 1 };
  const stonePickaxeRecipe = {
    result: { id: ids.stone_pickaxe, count: 1 },
    inShape: [
      [{ id: ids.cobblestone, count: 1 }, { id: ids.cobblestone, count: 1 }, { id: ids.cobblestone, count: 1 }],
      [empty, { id: ids.stick, count: 1 }, empty],
      [empty, { id: ids.stick, count: 1 }, empty],
    ],
    delta: [
      { id: ids.cobblestone, count: -3 },
      { id: ids.stick, count: -2 },
      { id: ids.stone_pickaxe, count: 1 },
    ],
  };
  const stickRecipe = {
    result: { id: ids.stick, count: 4 },
    inShape: [
      [{ id: ids.oak_planks, count: 1 }],
      [{ id: ids.oak_planks, count: 1 }],
    ],
    delta: [
      { id: ids.oak_planks, count: -2 },
      { id: ids.stick, count: 4 },
    ],
  };

  assert.deepEqual(recipeRequirements(stonePickaxeRecipe, registry), { cobblestone: 3, stick: 2 });
  assert.deepEqual(recipeRequirements(stickRecipe, registry), { oak_planks: 2 });
});

test('crafting dependency expansion reports missing raw materials', () => {
  const recipes = [
    recipe('oak_planks_from_log', 'oak_planks', 4, [['oak_log', 1]]),
    recipe('stick_from_planks', 'stick', 4, [['oak_planks', 2]]),
    recipe('wooden_pickaxe', 'wooden_pickaxe', 1, [['oak_planks', 3], ['stick', 2]]),
  ];
  const plan = expandCraftingPlan(
    { name: 'wooden_pickaxe', count: 1 },
    {
      inventory: { oak_log: 1 },
      recipeBook: buildRecipeBook(recipes, registry),
      registry,
    }
  );

  assert.equal(plan.ok, false);
  assert.deepEqual(plan.missing, { oak_log: 1 });
  assert.deepEqual(plan.craftPlan.map((step) => `${step.item}:${step.times}`), [
    'oak_planks:1',
    'oak_planks:1',
    'stick:1',
    'wooden_pickaxe:1',
  ]);
});

test('crafting dependency expansion succeeds when inventory can satisfy recursive recipes', () => {
  const recipes = [
    recipe('oak_planks_from_log', 'oak_planks', 4, [['oak_log', 1]]),
    recipe('stick_from_planks', 'stick', 4, [['oak_planks', 2]]),
  ];
  const plan = expandCraftingPlan(
    { name: 'stick', count: 8 },
    {
      inventory: { oak_log: 1 },
      recipes,
      registry,
    }
  );

  assert.equal(plan.ok, true);
  assert.deepEqual(plan.missing, {});
  assert.deepEqual(plan.craftPlan.map((step) => `${step.item}:${step.times}`), [
    'oak_planks:1',
    'stick:2',
  ]);
  assert.deepEqual(plan.remaining, {});
});

test('selecting an inventory recipe considers the whole batch and wood convertible to planks', () => {
  const tables = registry.recipes[registry.itemsByName.crafting_table.id];
  const direct = selectRecipeForInventory(tables, registry, { birch_planks: 4, oak_planks: 8 }, 2);
  const derived = selectRecipeForInventory(tables, registry, { jungle_log: 1 });
  assert.deepEqual(recipeRequirements(direct, registry), { oak_planks: 4 });
  assert.deepEqual(recipeRequirements(derived, registry), { jungle_planks: 4 });
});

test('discarding an incomplete crafting table recipe leaves its planks and no phantom steps', () => {
  const inventory = Object.freeze({ acacia_planks: 3, oak_planks: 4 });
  const plan = expandCraftingPlan({ name: 'crafting_table' }, { inventory, registry });

  assert.equal(plan.ok, true);
  assert.deepEqual(plan.missing, {});
  assert.deepEqual(plan.remaining, { acacia_planks: 3 });
  assert.equal(plan.craftPlan.length, 1);
  assert.deepEqual(plan.craftPlan[0].requires, { oak_planks: 4 });
});

test('a warped fence needs all four warped planks, so the sticks must come from oak', () => {
  const inventory = { warped_planks: 4, oak_log: 1 };
  const plan = expandCraftingPlan({ name: 'warped_fence', count: 3 }, { inventory, registry });

  assert.equal(plan.ok, true);
  assert.deepEqual(plan.craftPlan.map((step) => step.item), ['oak_planks', 'stick', 'warped_fence']);
  assert.deepEqual(plan.craftPlan[1].requires, { oak_planks: 2 });
  assert.deepEqual(plan.remaining, { oak_planks: 2, stick: 2 });
});

test('stick batches use the chosen recipe yield and keep the surplus', () => {
  const plan = expandCraftingPlan({ name: 'stick', count: 7 }, { registry, inventory: { birch_planks: 4 } });

  assert.equal(plan.ok, true);
  assert.equal(plan.craftPlan.length, 1);
  assert.equal(plan.craftPlan[0].times, 2);
  assert.deepEqual(plan.craftPlan[0].requires, { birch_planks: 4 });
  assert.deepEqual(plan.remaining, { stick: 1 });
});

test('different plank stacks can supply separate runs of the same target', () => {
  const inventory = { oak_planks: 2, birch_planks: 2 };
  const plan = expandCraftingPlan({ name: 'stick', count: 8 }, { registry, inventory });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.craftPlan.map(step => step.requires), [{ birch_planks: 2 }, { oak_planks: 2 }]);
  assert.deepEqual(plan.remaining, {});
});

test('template duplication reuses a seed even when the net delta hides it', () => {
  const name = 'netherite_upgrade_smithing_template';
  const [template] = registry.recipes[registry.itemsByName[name].id];
  const delta = [{ name, count: 1 }, { name: 'diamond', count: -7 }, { name: 'netherrack', count: -1 }];
  const recipes = [{ ...template, delta }];
  const inputs = { diamond: 14, netherrack: 2 };
  const target = { name, count: 3 };
  assert.equal(expandCraftingPlan(target, { registry, recipes, inventory: inputs }).ok, false);

  const plan = expandCraftingPlan(target, { registry, recipes, inventory: { ...inputs, [name]: 1 } });
  assert.equal(plan.ok, true);
  assert.equal(plan.craftPlan.length, 2);
  for (const step of plan.craftPlan) {
    assert.deepEqual(step.requires, { [name]: 1, diamond: 7, netherrack: 1 });
    assert.equal(step.count, 2);
  }
  assert.deepEqual(plan.remaining, {});
});

test('the ingot to block cycle cannot create iron or hide the alternative nugget recipe', () => {
  const target = { name: 'iron_ingot' };
  const empty = expandCraftingPlan(target, { registry });
  assert.equal(empty.ok, false);
  assert.deepEqual(empty.missing, { iron_ingot: 1 });
  assert.deepEqual(empty.craftPlan, []);
  const short = expandCraftingPlan({ name: 'iron_block' }, { registry, inventory: { iron_ingot: 8 } });
  assert.deepEqual(short.missing, { iron_ingot: 1 });

  const plan = expandCraftingPlan(target, { registry, inventory: { iron_nugget: 9 } });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.craftPlan.map((step) => step.requires), [{ iron_nugget: 9 }]);
  assert.deepEqual(plan.remaining, {});
});

test('the depth limit allows ingredients on hand but prevents further expansion', () => {
  const target = { name: 'stick', count: 4 };
  const options = { registry, inventory: { oak_log: 1 } };
  assert.equal(expandCraftingPlan(target, { ...options, maxDepth: 1 }).ok, false);
  assert.equal(expandCraftingPlan(target, { ...options, maxDepth: 2 }).ok, true);
  const limited = expandCraftingPlan(target, { ...options, maxBranches: 1 });
  assert.equal(limited.ok, false);
  assert.equal(limited.limited, true);
  assert.deepEqual(limited.remaining, options.inventory);
});

test('tool requirement planning distinguishes harvest requirements from preferred tools', () => {
  const stone = toolRequirementsForBlock('stone', registry);
  const dirt = toolRequirementsForBlock('dirt', registry);
  const diamondOreWithStone = planToolForBlock('diamond_ore', { stone_pickaxe: 1 }, registry);
  const diamondOreWithIron = planToolForBlock('diamond_ore', { stone_pickaxe: 1, iron_pickaxe: 1 }, registry);

  assert.equal(stone.ok, true);
  assert.equal(stone.toolKind, 'pickaxe');
  assert.equal(stone.requiresTool, true);
  assert.ok(stone.harvestTools.includes('wooden_pickaxe'));
  assert.equal(dirt.ok, true);
  assert.equal(dirt.toolKind, 'shovel');
  assert.equal(dirt.requiresTool, false);
  assert.equal(diamondOreWithStone.ok, false);
  assert.equal(diamondOreWithStone.canHarvest, false);
  assert.ok(diamondOreWithStone.missingTools.includes('iron_pickaxe'));
  assert.equal(diamondOreWithIron.ok, true);
  assert.equal(diamondOreWithIron.selectedTool, 'iron_pickaxe');
});

test('smelting fuel planner chooses deterministic sufficient fuel with low overburn', () => {
  const plan = planSmeltingFuel({
    itemCount: 9,
    inventory: { coal: 1, oak_planks: 1, stick: 4 },
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.requiredTicks, 1800);
  assert.equal(plan.totalTicks, 1800);
  assert.equal(plan.excessTicks, 0);
  assert.deepEqual(plan.plan, [
    { item: 'coal', count: 1, burnTicks: 1600, totalTicks: 1600 },
    { item: 'stick', count: 2, burnTicks: 100, totalTicks: 200 },
  ]);
});

test('smelting job reports missing inputs and fuel separately', () => {
  const plan = planSmeltingJob({
    input: 'raw_iron',
    output: 'iron_ingot',
    count: 3,
    inventory: { raw_iron: 2, stick: 2 },
  });

  assert.equal(plan.ok, false);
  assert.deepEqual(plan.missingInputs, { raw_iron: 1 });
  assert.equal(plan.fuelPlan.ok, false);
  assert.equal(plan.fuelPlan.requiredTicks, 600);
  assert.equal(plan.fuelPlan.totalTicks, 200);
  assert.equal(plan.fuelPlan.missingTicks, 400);
  assert.deepEqual(plan.fuelPlan.plan, [
    { item: 'stick', count: 2, burnTicks: 100, totalTicks: 200 },
  ]);
});

test('charcoal smelting reserves input logs before considering any surplus as fuel', () => {
  const job = { input: 'oak_log', output: 'charcoal', count: 3 };
  const short = planSmeltingJob({ ...job, inventory: { oak_log: 4 } });
  assert.equal(short.ok, false);
  assert.deepEqual(short.missingInputs, {});
  assert.equal(short.fuelPlan.missingTicks, 300);

  const enough = planSmeltingJob({ ...job, inventory: { oak_log: 5 } });
  assert.equal(enough.ok, true);
  assert.deepEqual(enough.fuelPlan.plan, [
    { item: 'oak_log', count: 2, burnTicks: 300, totalTicks: 600 },
  ]);
});

test('a single fuel slot reserves only the input still to be loaded', () => {
  const job = { input: 'oak_log', count: 3, inventory: { oak_log: 3, coal: 1 } };
  assert.equal(selectFurnaceFuel(job).item, 'coal');
  assert.equal(selectFurnaceFuel({ ...job, fuel: 'oak_log' }).ok, false);
  const resumed = selectFurnaceFuel({ ...job, inputCount: 1 });
  assert.deepEqual(resumed, { ok: true, item: 'oak_log', count: 2, burnTicks: 300 });
});
