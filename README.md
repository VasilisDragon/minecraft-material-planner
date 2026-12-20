# Minecraft Material Planner

You have four warped planks and an oak log. You need three warped fences.
If you spend two warped planks on sticks, you come up short. This planner
can back up, make sticks from the oak log and save all four warped planks
for the fences.

I pulled the inventory and recipe logic out of [Cairn](https://github.com/VasilisDragon/cairn)
so other bots and offline tools can use it. The package has no runtime
dependencies. It reads plain data and never connects to a server.

## Try it

Use Node.js 22 or newer. This example uses `minecraft-data` for the recipes.
You can also supply your own.

```sh
npm install https://github.com/VasilisDragon/minecraft-material-planner/releases/download/v0.1.0/vasilisdragon-minecraft-material-planner-0.1.0.tgz minecraft-data@3.110.2
```

Save this as `fence.mjs` and run `node fence.mjs`.

```js
import minecraftData from 'minecraft-data';
import { buildRecipeBook, expandCraftingPlan } from '@vasilisdragon/minecraft-material-planner';

const registry = minecraftData('1.21.4');
const recipeBook = buildRecipeBook(registry.recipes, registry);
const plan = expandCraftingPlan(
  { name: 'warped_fence', count: 3 },
  { registry, recipeBook, inventory: { warped_planks: 4, oak_log: 1 } }
);

console.log(plan.ok, plan.craftPlan.map(step => step.item));
// true [ 'oak_planks', 'stick', 'warped_fence' ]
console.log(plan.remaining);
// { oak_planks: 2, stick: 2 }
```

## Planning crafts

- `expandCraftingPlan(target, options)` treats `target.count` as the number
  of items you want. It uses inventory first and tries alternative recipes
  against a separate copy of the remaining stock. Each step lists its
  total input `requires`, number of runs `times` and total output `count`.
  The target is reserved, so `remaining` includes only spare items.
- Check `ok` before acting. On failure, `missing` describes shortages for a
  candidate plan. Its steps assume those supplies will be available.
  The search defaults to `maxDepth: 8` and `maxBranches: 4096` per pass.
  A `limited: true` result means the branch budget ran out. The search
  favors an executable plan and makes no guarantee of minimum total cost.
- Supply a `registry` alone for a single call, or reuse a `recipeBook`
  for many plans. You can also pass `recipes` directly. Use the same
  registry for numeric item IDs and recipes. The planner reads shaped,
  shapeless and delta inputs and tracks the primary output. Workstation
  access, container returns and item metadata are outside its scope.
- `selectRecipeForInventory(recipes, registry, inventory, craftCount)`
  ranks a list of candidate recipes for a bot. Here `craftCount` counts
  recipe runs. It checks direct ingredients and estimates plank support
  from matching wood. Use `expandCraftingPlan` to check a whole chain.

## Other helpers

Inventories can be count records, maps or arrays of `{ name, count }` stacks.

| Task | Function |
| --- | --- |
| Combine stacks and check a bill of materials | `normalizeCounts`, `mergeCounts`, `missingItems`, `canSatisfy` |
| Plan nearby withdrawals from stores with `id`, `position` and `items` | `planMaterialFulfillment({ requirements, inventory, storages, from })` |
| Check a block's harvest rules and choose a tool on hand | `planToolForBlock(blockName, inventory, registry)` |
| Reserve the inputs and combine fuels for a batch | `planSmeltingJob({ input, output, count, inventory })` |
| Choose one fuel type for a single furnace slot | `selectFurnaceFuel({ input, count, inventory, fuel })` |

Fuel estimates assume 200 ticks per item and use a small table plus
suffix rules. Check the fuel values for your game version. For a resumed
furnace job, set `inputCount` to the amount still waiting to be loaded.

## Development

Run `npm ci` and `npm test` in a checkout. Tests use the Java Edition
1.21.4 registry and small synthetic recipes. No bot, world or model is needed.

Licensed under [AGPL-3.0-only](LICENSE).
