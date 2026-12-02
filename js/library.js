/*
 * js/library.js  ->  window.CaliLib
 * The CaliLog exercise library: every exercise, the eight skill paths, the two programmes (the default plan),
 * the warm-up / cool-down / mobility routines, a beginner glossary and the plan's three rules.
 * Pure data plus five tiny lookup helpers. No DOM, no storage, no dependencies. Classic script, one IIFE.
 * Treat everything in here as READ-ONLY: copy before you sort or change anything.
 *
 * Test:  node tools/validate-library.js              (schema + content, exit 0 = pass)
 *        node tools/validate-library.js --self-test  (proves the validator's checks fire)
 * Load in Node:  vm.runInNewContext(source, { window: {} })  ->  sandbox.window.CaliLib
 *                (with no window at all the library attaches to the global object instead)
 *
 * CaliLib = {
 *   VERSION: 1,
 *   CATEGORIES: [ { id, label } ]   skill 'Skill', push 'Push', pull 'Pull', legs 'Legs', core 'Core',
 *                                   mobility 'Warm-up & mobility'   (in this order)
 *   EXERCISES:  [ Exercise ]        67 entries: 54 kind 'work' + 13 kind 'drill', grouped in category order
 *   PATHS:      [ Path ]            hspu, planche, lsit, handstand, muscle-up, front-lever, back-lever, pistol
 *   PROGRAMMES: [ Programme ]       'home' (weekly, 7 days) then 'gym' (flex, 1 session)
 *   ROUTINES:   { warmup, cooldown, mobility }   each a Routine
 *   GLOSSARY:   [ { term, text } ]  1 or 2 plain sentences each
 *   RULES:      { goldenRule, moveUpWhen, howOften }   the plan's own wording, verbatim
 *   exercise(id)  -> Exercise  | undefined
 *   path(id)      -> Path      | undefined
 *   programme(id) -> Programme | undefined
 *   routine(id)   -> Routine   | undefined
 *   chain(exerciseId) -> [id, ...]  the whole prev/next line containing the exercise, easiest first.
 *                                   A lone exercise gives [id]; an unknown id gives []. A new array every call.
 * }
 *
 * Exercise = {
 *   id          kebab-case, unique, STABLE (animation poses and saved logs are keyed on it)
 *   name        display name
 *   category    'skill'|'push'|'pull'|'legs'|'core'|'mobility'
 *   kind        'work' (logged set by set) | 'drill' (warm-up / mobility / stretch, only ticked off; always 'mobility')
 *   unit        'reps'|'sec'   what one set is measured in
 *   perSide     true = each set is done on each side; log the value once and show "each side"
 *   level       1..5   1 first-day beginner, 2 novice, 3 intermediate, 4 advanced, 5 elite
 *   equipment   [ 'bar'|'chairs'|'wall'|'box'|'table'|'parallettes'|'band'|'doorframe'|'rings' ]   [] = floor only.
 *               'chairs' = two sturdy chairs to hold yourself up on; 'box' = one chair or box for your feet or to sit to.
 *   muscles     2 to 4 plain names, primary first
 *   summary     one sentence: what it is and what it builds toward
 *   setup       1 to 3 steps to get into the start position
 *   cues        3 to 5 imperative cues, each at most 110 characters
 *   mistakes    2 to 4 strings, each "Mistake - fix" with exactly one spaced hyphen (split on ' - '), at most 130 characters
 *   practice    1 to 3 sentences on how to practise and when to stop a set
 *   dosage      { sets:[min,max], range:[min,max], restSec:[min,max], rir:[min,max], perWeek:[min,max] }
 *               the default prescription while you are working on this move; range is in "unit".
 *               Drills carry one too so the shape is uniform, but there it is only a rough guide:
 *               restSec [0,0] means "no rest needed" and rir [4,5] means "easy" - do not show RIR for drills.
 *   goal        number (in "unit", best single set) that counts as owning the move; null for drills
 *   goalPhase   'Weeks 1–4' etc. for the 18 goals that come with the plan, otherwise null
 *   prev, next  id|null   the next-easier / next-harder variation in the same line (filled in from LINES below)
 *   nextWhen    the standard for moving on to "next"; null when there is no next
 *   paths       [pathId]  every path whose steps or support list include this exercise (filled in from PATHS)
 *   alt         [id]      drop-in substitutes when equipment is missing (always the same unit)
 *   safety      one sentence, or null when there is nothing special to flag
 * }
 *
 * Path = {
 *   id, name, tagline (at most 60 characters), summary (2 or 3 sentences), timeline (honest expectation),
 *   equipment: [same words as Exercise.equipment],
 *   prerequisites: [ { text, exerciseId|null } ]      what you should manage before starting step 1
 *   howToTrain: [3 to 5 rules], frequency: { perWeek:[min,max], restDays: n }   n = rest days between sessions
 *   steps: [ { exerciseId, standard, dosage: { sets, range, restSec, rir }, tip } ]   easiest to hardest;
 *          "standard" is what you must hit before moving to the next step
 *   support: [exerciseId]                              accessory exercises to keep doing alongside the steps
 *   placement: [ { q, yes } ]   3 to 5 yes/no questions, easiest first. Ask in order and stop at the first "no".
 *          Start at the "yes" step index of the last question answered yes (step 0 if none). Never decreasing.
 *   safety: [string]
 * }
 *
 * Programme = { id: 'home'|'gym', name, summary, kit: string|null, schedule: 'weekly'|'flex',
 *               perWeek: [min,max]|null, restDays: n|null (both flex only), days: [ Day ] }
 *   weekly = 7 days, one per weekday; flex = 1 session done perWeek times a week on days you choose.
 * Day  = { id, dow: 0..6 (0 = Sunday) | null for flex, title, type: 'skill'|'strength'|'mobility'|'rest',
 *          minutes: number|null, note: string|null, items: [ Item ] }      a rest day has items [] and a note
 * Item = one of
 *   { slot, block: 'warmup'|'skill'|'strength'|'core'|'mobility'|'cooldown', exerciseId, altExerciseId: id|null,
 *     sets: [min,max], range: [min,max], unit: 'reps'|'sec'|'min', perSide, rest: string|null (as written in the plan),
 *     restSec: number|null (midpoint, for the timer), rir: [min,max]|null (null only for the easy walk),
 *     note (the plan's "How to do it" text, verbatim), optional: boolean, light: boolean }
 *   { slot, block: 'warmup'|'cooldown'|'mobility', routine: 'warmup'|'cooldown'|'mobility', minutes, note }
 *   Tell them apart with ('routine' in item). "slot" is unique across both programmes: home-mon-1 ... gym-11.
 * Routine = { id, name, minutes, items: [ { exerciseId, dose: string, sets: number, note } ] }
 *
 * The two programmes, the warm-up and cool-down routines, the 18 goals and RULES are the source plan,
 * word for word. Do not "improve" them: tools/validate-library.js holds an independent copy and compares row by row.
 * Saturday has 6 items because the plan lists 6 rows for it (there is no cool-down row on that day).
 */
(function (root) {
  'use strict';

  var CATEGORIES = [
    { id: 'skill', label: 'Skill' },
    { id: 'push', label: 'Push' },
    { id: 'pull', label: 'Pull' },
    { id: 'legs', label: 'Legs' },
    { id: 'core', label: 'Core' },
    { id: 'mobility', label: 'Warm-up & mobility' }
  ];

  /* prev/next lines, easiest first. Exercise.prev / .next are filled in from this table at the bottom of the file. */
  var LINES = [
    ['support-hold', 'tuck-l-sit', 'one-leg-l-sit', 'l-sit', 'v-sit'],
    ['box-pike-hold', 'wall-walk', 'wall-handstand-hold', 'freestanding-handstand'],
    ['frog-stand', 'tuck-planche', 'advanced-tuck-planche', 'straddle-planche', 'full-planche'],
    ['skin-the-cat', 'tuck-back-lever', 'advanced-tuck-back-lever', 'straddle-back-lever', 'back-lever'],
    ['tuck-front-lever', 'advanced-tuck-front-lever', 'one-leg-front-lever', 'straddle-front-lever', 'front-lever'],
    ['muscle-up-negative', 'muscle-up'],
    ['push-up', 'feet-elevated-push-up'],
    ['pike-push-up', 'elevated-pike-push-up', 'wall-hspu-negative', 'wall-hspu'],
    ['negative-pull-up', 'pull-up', 'chest-to-bar-pull-up'],
    ['assisted-pistol-squat', 'box-pistol-squat', 'pistol-squat'],
    ['hollow-body-hold', 'hollow-body-rock']
  ];

  /* dosage: sets, range (in the exercise's unit), rest in seconds, reps in reserve, sessions per week */
  function dose(sets, range, restSec, rir, perWeek) {
    var d = { sets: sets.slice(), range: range.slice(), restSec: restSec.slice(), rir: rir.slice() };
    if (perWeek) d.perWeek = perWeek.slice();   /* path steps leave perWeek out: the path's frequency covers it */
    return d;
  }

  /* Turns the short literals below into complete Exercise objects (every field present, in schema order). */
  function build(kind, category, list) {
    return list.map(function (o) {
      return {
        id: o.id, name: o.name, category: category, kind: kind, unit: o.unit, perSide: o.perSide === true,
        level: o.level, equipment: o.equipment || [], muscles: o.muscles, summary: o.summary, setup: o.setup,
        cues: o.cues, mistakes: o.mistakes, practice: o.practice, dosage: o.dosage,
        goal: typeof o.goal === 'number' ? o.goal : null, goalPhase: o.goalPhase || null,
        prev: null, next: null, nextWhen: o.nextWhen || null, paths: [], alt: o.alt || [], safety: o.safety || null
      };
    });
  }

  /* ------------------------------------------------------------------ skill ---- */

  var SKILL = build('work', 'skill', [
    {
      id: 'support-hold', name: 'Support hold', unit: 'sec', level: 1, equipment: ['chairs'],
      muscles: ['shoulders', 'triceps', 'core'],
      summary: 'A straight-arm hold with your body hanging between two supports, and the first step of the L-sit.',
      setup: [
        'Set two sturdy chairs, parallettes or dip bars a little wider than your hips.',
        'Put a hand on each, with your wrists under your shoulders.',
        'Lock your arms, then bend your knees to lift your feet off the floor.'
      ],
      cues: [
        'Lock your elbows and keep them locked.',
        'Push down hard so your shoulders move away from your ears.',
        'Squeeze your glutes and keep your legs still under you.',
        'Look straight ahead and breathe normally.'
      ],
      mistakes: [
        'Shoulders creeping up to your ears - push the supports down and make your neck long.',
        'Soft, bent elbows - turn the insides of your elbows to face forward and lock them.',
        'Swinging legs - squeeze your glutes and press your thighs together.'
      ],
      practice: 'Hold only while your shoulders stay down and your arms stay locked. End the set a few seconds before they would give way.',
      dosage: dose([3, 3], [20, 30], [60, 60], [1, 2], [2, 3]),
      goal: 30, goalPhase: 'Weeks 1–4',
      nextWhen: 'Move up when all 3 sets reach 30 seconds with locked arms and your shoulders pushed down.',
      safety: 'Use chairs that cannot slide or tip, and test them with part of your weight first.'
    },
    {
      id: 'tuck-l-sit', name: 'Tuck L-sit', unit: 'sec', level: 2, equipment: ['chairs'],
      muscles: ['core', 'hip flexors', 'shoulders', 'triceps'],
      summary: 'A support hold with your knees pulled up to your chest, which builds the pushing-down and hip strength for the full L-sit.',
      setup: [
        'Sit between two sturdy chairs or parallettes, or on the floor, with your hands beside your hips.',
        'Lock your arms and push down until your hips lift.',
        'Pull your knees to your chest so your feet leave the floor.'
      ],
      cues: [
        'Push down hard through locked arms.',
        'Pull your knees up to your chest and keep them there.',
        'Keep your shoulders down, away from your ears.',
        'Keep your hips between your hands, not behind them.'
      ],
      mistakes: [
        'Feet resting on the floor - pull your knees higher, or use chairs for more room.',
        'Bent arms - lock your elbows before you lift your feet.',
        'Shoulders shrugged up - push the supports away and lengthen your neck.',
        'Hips drifting back behind your hands - lean your shoulders slightly forward.'
      ],
      practice: 'Short, sharp holds beat long, sagging ones. End each set while your arms are still locked and your knees are still high. When 20 seconds is easy, straighten one leg, then both.',
      dosage: dose([4, 5], [10, 20], [60, 90], [2, 3], [2, 3]),
      goal: 20, goalPhase: 'Weeks 1–8',
      nextWhen: 'Move up when every set reaches 20 seconds with locked arms and your feet clear of the floor.',
      safety: 'Use chairs or parallettes that cannot slide or tip, and test them with part of your weight first.'
    },
    {
      id: 'one-leg-l-sit', name: 'One-leg L-sit', unit: 'sec', level: 2, equipment: ['chairs'],
      muscles: ['core', 'hip flexors', 'quads', 'shoulders'],
      summary: 'A tuck L-sit with one leg held straight out in front, the half-way step to the full L-sit.',
      setup: [
        'Get into a tuck L-sit on chairs, parallettes or the floor.',
        'Straighten one leg out in front at hip height and keep the other knee tucked.'
      ],
      cues: [
        'Lock the knee of the straight leg and point your toes.',
        'Keep the straight leg level with your hips.',
        'Push down through locked arms the whole time.',
        'Swap the straight leg each set.'
      ],
      mistakes: [
        'Straight leg dropping toward the floor - squeeze the thigh hard and shorten the hold.',
        'Bent knee on the straight leg - tighten your thigh until the knee locks.',
        'Leaning back to lift the leg - keep your shoulders over your hands.'
      ],
      practice: 'Swap legs each set so both sides get the same work. Stop when the straight leg drops below hip height. A cramp in the thigh is normal at first and fades with practice.',
      dosage: dose([4, 5], [8, 15], [60, 90], [2, 3], [2, 3]),
      goal: 15,
      nextWhen: 'Move up when every set reaches 15 seconds on either leg with the knee locked.',
      safety: 'Use chairs or parallettes that cannot slide or tip, and test them with part of your weight first.'
    },
    {
      id: 'l-sit', name: 'L-sit', unit: 'sec', level: 3, equipment: ['chairs'],
      muscles: ['core', 'hip flexors', 'quads', 'shoulders'],
      summary: 'A straight-arm hold with both legs straight out in front at hip height, the classic test of core and hip strength.',
      setup: [
        'Sit between chairs or parallettes, or on the floor, with your hands beside your hips.',
        'Lock your arms and push down until your hips lift.',
        'Lift both legs straight out in front, level with your hips.'
      ],
      cues: [
        'Lock both knees and point your toes.',
        'Push down so hard that your hips lift up and forward between your hands.',
        'Keep your heels level with your hips.',
        'Keep your chest up and your shoulders down.'
      ],
      mistakes: [
        'Knees bending - squeeze your thighs, or go back to one leg for a while.',
        'Feet sinking below hip height - end the set, that was your last good second.',
        'Rounded, slumped chest - lift your chest and push taller through your arms.',
        'Hips behind your hands - lean forward a little and push your hips through.'
      ],
      practice: 'Count only the seconds with straight knees and level heels. Several holds of 5 to 10 seconds teach more than one long, sinking hold.',
      dosage: dose([4, 5], [5, 20], [60, 90], [2, 3], [2, 3]),
      goal: 10, goalPhase: 'Weeks 9–12+',
      nextWhen: 'Move up when every set reaches 20 seconds with locked knees and your heels level with your hips.',
      safety: 'Use chairs or parallettes that cannot slide or tip, and test them with part of your weight first.'
    },
    {
      id: 'v-sit', name: 'V-sit', unit: 'sec', level: 4, equipment: ['parallettes'],
      muscles: ['core', 'hip flexors', 'triceps', 'shoulders'],
      summary: 'An L-sit with your legs lifted well above hip height so your body makes a V, the hardest step of the L-sit line.',
      setup: [
        'Start in a solid L-sit on parallettes or the floor.',
        'Lean your shoulders back a little and push your hips forward between your arms.',
        'Lift your straight legs up toward your face.'
      ],
      cues: [
        'Push your hips forward past your hands as your legs rise.',
        'Keep your knees locked and your toes pointed.',
        'Push down and slightly back through locked arms.',
        'Bring your legs toward your chest, not your chest toward your legs.'
      ],
      mistakes: [
        'Bending your knees to get your feet higher - keep them locked and accept a lower V.',
        'Hips staying behind your hands - push them forward before you lift.',
        'Bent elbows - lock your arms and turn your hands out slightly.'
      ],
      practice: 'Work in holds of a few seconds with full rest. Keep one or two L-sit sets in your week so the base stays strong.',
      dosage: dose([4, 6], [3, 10], [90, 120], [2, 3], [2, 3]),
      goal: 10
    },
    {
      id: 'box-pike-hold', name: 'Box pike hold', unit: 'sec', level: 1, equipment: ['box'],
      muscles: ['shoulders', 'upper back', 'core'],
      summary: 'A hold with your feet on a chair and your hips stacked over your shoulders, which gets you used to being upside down before any handstand.',
      setup: [
        'Kneel on all fours with a sturdy chair or box behind you and your hands flat on the floor.',
        'Put your feet up on the seat, one at a time.',
        'Walk your hands back toward the chair and lift your hips until they are over your shoulders.'
      ],
      cues: [
        'Stack your hips straight above your shoulders.',
        'Lock your arms and push the floor away.',
        'Let your head hang between your arms and look at your feet.',
        'Spread your fingers and press them into the floor.'
      ],
      mistakes: [
        'Hips behind your shoulders - walk your hands closer to the chair.',
        'Bent elbows - lock them and push tall through your shoulders.',
        'Holding your breath - breathe slowly, because staying calm is the point.',
        'Looking forward at the floor - tuck your chin and look at your feet.'
      ],
      practice: 'Aim for calm, steady time upside down. Come down by stepping one foot to the floor as soon as your shoulders tire or your arms start to bend.',
      dosage: dose([3, 4], [20, 30], [60, 60], [1, 2], [2, 3]),
      goal: 30, goalPhase: 'Weeks 1–4',
      nextWhen: 'Move up when every set reaches 30 seconds with your hips over your shoulders and you feel calm upside down.',
      safety: 'Put the chair against a wall so it cannot slide away from you.'
    },
    {
      id: 'wall-walk', name: 'Wall walk', unit: 'reps', level: 2, equipment: ['wall'],
      muscles: ['shoulders', 'core', 'triceps'],
      summary: 'A walk with your feet up a wall and your hands in toward it, the bridge from the box pike to a chest-to-wall handstand.',
      setup: [
        'Start in a push-up position with your feet against the bottom of a wall.',
        'Check that the floor around you is clear.'
      ],
      cues: [
        'Walk your feet up the wall and your hands back toward it, one small step at a time.',
        'Keep your arms locked and push tall through your shoulders.',
        'Squeeze your glutes and keep your ribs pulled in.',
        'Walk back out the same way, slowly, until you are in a push-up position again.'
      ],
      mistakes: [
        'Going higher than you can walk back from - stop at a height you control and add to it over weeks.',
        'Sagging, arched lower back - squeeze your glutes and pull your ribs in.',
        'Dropping down in a rush - walk your hands out step by step.',
        'Bent arms - keep them locked from start to finish.'
      ],
      practice: 'One rep is up and back down. Go only as high as you can walk back down from under control, and rest fully between reps.',
      dosage: dose([3, 4], [2, 5], [90, 120], [1, 2], [2, 3]),
      goal: 5,
      nextWhen: 'Move up when every set reaches 5 walks that finish with your chest close to the wall and a controlled walk back down.',
      safety: 'End a rep early if your arms start to shake, because a fall from the top lands on your head or back.'
    },
    {
      id: 'wall-handstand-hold', name: 'Wall handstand hold', unit: 'sec', level: 2, equipment: ['wall'],
      muscles: ['shoulders', 'upper back', 'core', 'forearms'],
      summary: 'A handstand held with your chest facing the wall, which builds the straight line and shoulder endurance for a freestanding handstand.',
      setup: [
        'Wall walk up until your hands are about a hand-length from the wall.',
        'Let only your toes touch the wall.'
      ],
      cues: [
        'Push the floor away until your shoulders are up by your ears.',
        'Squeeze your glutes and pull your ribs in so your body is one straight line.',
        'Look at the floor between your hands.',
        'Press your fingertips into the floor.',
        'Point your toes up the wall.'
      ],
      mistakes: [
        'Banana-shaped back - squeeze your glutes and pull your ribs down toward your hips.',
        'Sinking into your shoulders - push tall, as if trying to grow longer.',
        'Hands too far from the wall - walk in until only your toes touch.',
        'Staying up too long - walk down while you still have the strength to do it slowly.'
      ],
      practice: 'Hold for as long as you can stay tall and straight, then walk down under control. Always keep enough strength in hand for the walk back down.',
      dosage: dose([3, 4], [20, 60], [90, 120], [1, 2], [2, 4]),
      goal: 60, goalPhase: 'Later, once box pike is easy',
      nextWhen: 'Move up when you can hold 60 seconds, chest to the wall, with only your toes touching.',
      safety: 'Learn to walk down and to step out to the side before you hold for long, and keep the floor around you clear.'
    },
    {
      id: 'freestanding-handstand', name: 'Freestanding handstand', unit: 'sec', level: 3,
      muscles: ['shoulders', 'forearms', 'core', 'upper back'],
      summary: 'A handstand balanced away from the wall, held by small corrections from your fingers and wrists.',
      setup: [
        'Clear a space on a firm floor, near a wall if you want a safety net.',
        'Kick up gently with one leg leading, or float your toes off the wall from a chest-to-wall handstand.'
      ],
      cues: [
        'Press your fingertips into the floor to stop yourself tipping over.',
        'Push tall through your shoulders and keep your arms locked.',
        'Squeeze your glutes and legs together so your body moves as one piece.',
        'Look at the floor between your hands.',
        'Kick up gently, with just enough force to reach the top.'
      ],
      mistakes: [
        'Kicking up too hard - use less force and aim to arrive slowly.',
        'Walking on your hands to save it - keep your hands still and correct with your fingers.',
        'Arched back with your legs hanging over - squeeze your glutes and pull your ribs in.',
        'Practising when tired - stop while your attempts are still tidy.'
      ],
      practice: 'Many short attempts work better than a few long ones. Count the seconds you actually balance, and stop the session when your kick-ups get wild.',
      dosage: dose([5, 8], [5, 30], [60, 90], [2, 3], [3, 5]),
      goal: 30,
      safety: 'Learn to turn out to the side and step down before you practise away from the wall.'
    },
    {
      id: 'planche-lean', name: 'Planche lean', unit: 'sec', level: 1,
      muscles: ['shoulders', 'core', 'wrists', 'biceps'],
      summary: 'A push-up position with locked arms and your shoulders leaned past your hands, which prepares your shoulders, wrists and elbows for the planche.',
      setup: [
        'Start in a push-up position with your arms locked and your hands turned out a little.',
        'Tuck your tailbone and squeeze your glutes so your body is one straight line.'
      ],
      cues: [
        'Lean your shoulders forward past your hands.',
        'Keep your arms locked the whole time.',
        'Push the floor away so your shoulder blades spread apart and your upper back rounds.',
        'Keep your hips level with your shoulders.',
        'Lean a little further each week.'
      ],
      mistakes: [
        'Bending your elbows as you lean - lean less far and keep them locked.',
        'Hips piking up - squeeze your glutes and keep one line from shoulders to heels.',
        'Shoulder blades pinching together - push the floor away and round your upper back.',
        'Leaning too far too soon - add a few centimetres a week, not a session.'
      ],
      practice: 'Hold a lean you could keep for a few more seconds, with locked arms. Add distance slowly, a little further each week, because wrists and elbows adapt more slowly than muscles.',
      dosage: dose([4, 4], [10, 20], [60, 90], [2, 3], [2, 3]),
      goal: 20, goalPhase: 'Weeks 1–4',
      safety: 'Warm up your wrists first, and lean less if you feel sharp pain in a wrist or in the crease of an elbow.'
    },
    {
      id: 'frog-stand', name: 'Frog stand', unit: 'sec', level: 2,
      muscles: ['shoulders', 'triceps', 'wrists', 'core'],
      summary: 'A balance on your hands with your knees resting on the backs of your bent arms, the first step toward the tuck planche.',
      setup: [
        'Squat down and put your hands flat on the floor, shoulder-width apart, fingers spread.',
        'Bend your elbows a little and rest your knees on the backs of your upper arms, just above the elbows.'
      ],
      cues: [
        'Tip forward slowly until your feet lift off the floor.',
        'Look at the floor a little in front of your hands, not at your feet.',
        'Grip the floor with your fingertips to stop yourself tipping too far.',
        'Lift your hips high and round your upper back.'
      ],
      mistakes: [
        'Jumping into it - tip forward slowly and let your feet float up.',
        'Looking back at your feet - look ahead of your hands, because your body follows your eyes.',
        'Knees sliding down your arms - place them higher and squeeze them in.',
        'Fear of tipping onto your face - put a cushion in front of you while you learn.'
      ],
      practice: 'Treat it as balance practice: calm, quiet holds. Step down before your wrists ache. When 20 seconds is easy, try lifting your knees off your elbows into a tuck planche.',
      dosage: dose([3, 4], [10, 20], [60, 90], [1, 2], [2, 3]),
      goal: 20, goalPhase: 'Weeks 5–8',
      nextWhen: 'Move up when every set reaches 20 seconds and the balance feels easy.',
      safety: 'Warm up your wrists first, and keep a cushion in front of your head until you trust the balance.'
    },
    {
      id: 'tuck-planche', name: 'Tuck planche', unit: 'sec', level: 3,
      muscles: ['shoulders', 'core', 'biceps', 'wrists'],
      summary: 'A hold on locked arms with your knees tucked to your chest and your feet off the floor, the first true planche position.',
      setup: [
        'Squat with your hands on the floor or on parallettes, shoulder-width apart.',
        'Lock your arms and lean your shoulders forward past your hands.',
        'Pull your knees to your chest and lift your feet.'
      ],
      cues: [
        'Lock your elbows before your feet leave the floor.',
        'Lean forward until your hips rise to shoulder height.',
        'Push the floor away and round your upper back.',
        'Pull your knees tight to your chest.'
      ],
      mistakes: [
        'Bent elbows - go back to planche leans and frog stands until your arms can stay locked.',
        'Hips low with your knees hanging - lean further forward and lift your hips.',
        'Lifting your feet without leaning - move your shoulders in front of your hands first.',
        'Long, shaky holds - cut the set short and do more of them.'
      ],
      practice: 'Use short holds with locked arms and full rests. A clean 5 seconds counts for more than a bent-arm 15.',
      dosage: dose([4, 5], [5, 15], [90, 120], [2, 3], [2, 3]),
      goal: 10, goalPhase: 'Weeks 9–12+',
      nextWhen: 'Move up when every set reaches 15 seconds with locked arms and your hips at shoulder height.',
      safety: 'Stop for the day if you feel sharp pain in a wrist or in the crease of an elbow.'
    },
    {
      id: 'advanced-tuck-planche', name: 'Advanced tuck planche', unit: 'sec', level: 4,
      muscles: ['shoulders', 'core', 'biceps', 'lower back'],
      summary: 'A tuck planche with a flat back and your knees moved back from your chest, which loads your shoulders far more.',
      setup: [
        'Get into a solid tuck planche.',
        'Lift your hips and flatten your back until it is level with the floor.',
        'Let your knees move back until your thighs point down at the floor.'
      ],
      cues: [
        'Flatten your back until it is level with the floor.',
        'Move your knees back from your chest until they are under your hips.',
        'Lean further forward to balance your longer body.',
        'Keep your elbows locked and push the floor away.'
      ],
      mistakes: [
        'Rounded back with your knees still at your chest - lift your hips and open the angle at them.',
        'Elbows unlocking - shorten the hold or go back a step.',
        'Hips above your shoulders - lower them until your back is level.'
      ],
      practice: 'Expect your hold time to drop sharply compared with the tuck planche. Keep every hold short and clean, and rest 2 to 3 minutes between them.',
      dosage: dose([4, 5], [5, 15], [120, 180], [2, 3], [2, 3]),
      goal: 10,
      nextWhen: 'Move up when every set reaches 15 seconds with a flat back and locked arms.',
      safety: 'Add hold time slowly, because the load on your elbows and biceps tendons rises quickly at this step.'
    },
    {
      id: 'straddle-planche', name: 'Straddle planche', unit: 'sec', level: 5,
      muscles: ['shoulders', 'core', 'biceps', 'glutes'],
      summary: 'A planche with straight legs spread wide apart, which shortens your lever just enough to make a straight-body hold possible.',
      setup: [
        'From an advanced tuck planche, or from a deep planche lean, lock your arms and lean forward.',
        'Straighten your legs out behind you and open them as wide as you can.'
      ],
      cues: [
        'Open your legs wide and lock your knees.',
        'Squeeze your glutes so your hips stay level with your shoulders.',
        'Lean forward until your feet float.',
        'Keep your elbows locked and your upper back rounded.'
      ],
      mistakes: [
        'Hips piked up above your shoulders - squeeze your glutes and lower your hips into line.',
        'Bent elbows - the step is too hard for now, so go back to the advanced tuck.',
        'Legs sagging below your hips - shorten the hold and widen the straddle.'
      ],
      practice: 'Train it in holds of a few seconds, fully rested. Film yourself from the side, because a level body feels much higher than it is.',
      dosage: dose([4, 6], [3, 10], [120, 180], [1, 2], [2, 3]),
      goal: 10,
      nextWhen: 'Move up when every set reaches 10 seconds with straight legs and your hips level with your shoulders.',
      safety: 'Never jump into the position, because a sudden load on locked arms is how elbow and biceps injuries happen.'
    },
    {
      id: 'full-planche', name: 'Full planche', unit: 'sec', level: 5,
      muscles: ['shoulders', 'core', 'biceps', 'glutes'],
      summary: 'The finished skill, with your whole body held straight and level on locked arms and your legs together.',
      setup: [
        'From a straddle planche, or from a deep planche lean, lock your arms and lean forward.',
        'Bring your straight legs together behind you and lift them level with your shoulders.'
      ],
      cues: [
        'Squeeze your legs together and point your toes.',
        'Lean forward until your shoulders are well in front of your hands.',
        'Squeeze your glutes to keep your body in one flat line.',
        'Keep your elbows locked and push the floor away.'
      ],
      mistakes: [
        'Hips higher than your shoulders - lower them until your body is level.',
        'Elbows bending under the load - keep working the straddle until they stay locked.',
        'Legs drifting apart - narrow the straddle gradually over many weeks instead.'
      ],
      practice: 'Work in very short holds with long rests, and stop the session when your hips start to rise. Progress here is measured in months, so be patient.',
      dosage: dose([4, 6], [2, 5], [150, 180], [1, 2], [2, 3]),
      goal: 5,
      safety: 'Warm up thoroughly and never train it on sore elbows or wrists.'
    },
    {
      id: 'skin-the-cat', name: 'Skin the cat', unit: 'reps', level: 2, equipment: ['bar'],
      muscles: ['shoulders', 'lats', 'core', 'biceps'],
      summary: 'A slow roll from a hang, feet through your arms, into a hang with your arms behind you and back again, which builds the shoulder range for the back lever.',
      setup: [
        'Hang from a bar or rings with an overhand grip, hands shoulder-width apart.',
        'Use a low bar or rings at first, so your feet can reach the floor at the bottom.'
      ],
      cues: [
        'Tuck your knees and lift them between your arms, close to the bar.',
        'Roll through slowly and lower your feet behind you as far as is comfortable.',
        'Pause in the bottom hang for a second or two.',
        'Pull your knees back through and return to the starting hang.',
        'Keep your grip tight the whole way round.'
      ],
      mistakes: [
        'Dropping into the bottom position - lower slowly and stop where your shoulders tell you to.',
        'Hanging on with tired hands - end the set while your grip is still strong.',
        'Bending your arms a lot - keep them close to straight so your shoulders do the work.',
        'Forcing the stretch - let the range grow over weeks.'
      ],
      practice: 'Move slowly enough that you could stop at any point. Do few, careful reps, and end the set while your grip is still strong.',
      dosage: dose([3, 3], [2, 5], [90, 120], [2, 3], [2, 2]),
      goal: 5,
      nextWhen: 'Move up when every set reaches 5 slow reps with a 2 second pause at the bottom and no shoulder pain.',
      safety: 'This takes your shoulders to the end of their range, so stop at once if you feel a pinch or sharp pain at the front of a shoulder.'
    },
    {
      id: 'tuck-back-lever', name: 'Tuck back lever', unit: 'sec', level: 3, equipment: ['bar'],
      muscles: ['shoulders', 'chest', 'biceps', 'core'],
      summary: 'A face-down hang with your arms behind you, knees tucked and your back level with the floor, the first step of the back lever.',
      setup: [
        'Hang from a bar or rings with an overhand grip and roll through as in skin the cat.',
        'Stop when you are upside down with your knees tucked.',
        'Lower your hips slowly until your back is level with the floor.'
      ],
      cues: [
        'Keep your arms straight and squeeze them in toward your sides.',
        'Lower your hips until your back is level, then stop.',
        'Keep your knees tight to your chest.',
        'Look at the floor just ahead of you.'
      ],
      mistakes: [
        'Dropping below level - lower more slowly and stop while you can still pull back up.',
        'Bent arms - straighten them, even if the hold gets shorter.',
        'Shoulders rolling far forward - squeeze your arms toward your sides and keep your chest wide.'
      ],
      practice: 'Lower into each hold slowly and come out of it under control. End the set well before your grip or elbows tire.',
      dosage: dose([3, 4], [8, 20], [90, 120], [2, 3], [2, 2]),
      goal: 20,
      nextWhen: 'Move up when every set reaches 20 seconds with straight arms and a level back.',
      safety: 'Lower into the position slowly, because dropping into it strains the biceps tendon at the elbow.'
    },
    {
      id: 'advanced-tuck-back-lever', name: 'Advanced tuck back lever', unit: 'sec', level: 3, equipment: ['bar'],
      muscles: ['shoulders', 'chest', 'biceps', 'core'],
      summary: 'A tuck back lever with a flat back and your knees moved out under your hips, which makes your body a longer lever.',
      setup: [
        'Get into a tuck back lever.',
        'Flatten your back, then let your knees move away from your chest until they are under your hips.'
      ],
      cues: [
        'Flatten your back until it is level like a table.',
        'Move your knees away from your chest until they are under your hips.',
        'Keep your arms straight and squeezed toward your sides.',
        'Squeeze your glutes.'
      ],
      mistakes: [
        'Rounded back - open your hips until your back is flat.',
        'Hips dropping below your shoulders - shorten the hold.',
        'Elbows bending - keep them straight or go back to the tuck.'
      ],
      practice: 'Count only the seconds with a flat, level back and straight arms. Come out of each hold under control.',
      dosage: dose([3, 4], [6, 15], [90, 120], [2, 3], [2, 2]),
      goal: 15,
      nextWhen: 'Move up when every set reaches 15 seconds with a flat back and straight arms.',
      safety: 'Stop for the day if you feel sharp pain in the crease of an elbow.'
    },
    {
      id: 'straddle-back-lever', name: 'Straddle back lever', unit: 'sec', level: 4, equipment: ['bar'],
      muscles: ['shoulders', 'chest', 'biceps', 'glutes'],
      summary: 'A back lever with both legs straight and spread wide, the last step before the full back lever.',
      setup: [
        'From an upside-down hang with straight legs, open your legs wide.',
        'Lower your body slowly as one piece until it is level with the floor.'
      ],
      cues: [
        'Open your legs wide and lock your knees.',
        'Squeeze your glutes and tuck your tailbone so your back stays flat.',
        'Keep your arms straight and squeezed toward your sides.',
        'Lower slowly and stop when you are level.'
      ],
      mistakes: [
        'Arched, banana-shaped back - squeeze your glutes and pull your ribs in.',
        'Sinking below level - end the set while you can still pull back up.',
        'Bent arms - lock them, or go back to the advanced tuck.'
      ],
      practice: 'Lower into it from above and keep the holds short. Bring your legs closer together only when the hold is steady.',
      dosage: dose([3, 5], [4, 10], [120, 180], [2, 3], [2, 2]),
      goal: 10,
      nextWhen: 'Move up when every set reaches 10 seconds with straight legs and a flat back.',
      safety: 'Keep your sets short, because your biceps tendons take most of the strain once your legs are straight.'
    },
    {
      id: 'back-lever', name: 'Back lever', unit: 'sec', level: 4, equipment: ['bar'],
      muscles: ['shoulders', 'chest', 'biceps', 'glutes'],
      summary: 'The finished skill, a straight and level body hanging face down from straight arms behind you.',
      setup: [
        'From an upside-down hang, make your body straight with your legs together.',
        'Lower slowly as one piece until you are level with the floor.'
      ],
      cues: [
        'Squeeze your legs together and point your toes.',
        'Squeeze your glutes and keep your ribs pulled in.',
        'Keep your arms straight and squeezed toward your sides.',
        'Look at the floor just ahead of you, not up.'
      ],
      mistakes: [
        'Arching your back to look level - flatten it by squeezing your glutes and pulling your ribs in.',
        'Dropping past level - lower more slowly and stop early.',
        'Bent elbows - keep them locked.'
      ],
      practice: 'Lower into the hold from above and pull back up to finish, so you never drop out of it. Stop the set when your hips sink.',
      dosage: dose([3, 5], [3, 10], [120, 180], [2, 3], [2, 2]),
      goal: 10,
      safety: 'Never drop into a back lever, and stop for the day if the crease of an elbow hurts.'
    },
    {
      id: 'tuck-front-lever', name: 'Tuck front lever', unit: 'sec', level: 3, equipment: ['bar'],
      muscles: ['lats', 'core', 'upper back', 'forearms'],
      summary: 'A face-up hang with straight arms, knees tucked and your back level with the floor, the first step of the front lever.',
      setup: [
        'Hang from a bar with an overhand grip, hands shoulder-width apart.',
        'Tuck your knees to your chest.',
        'Lean back and lift your hips until your back is level with the floor.'
      ],
      cues: [
        'Keep your arms straight and push the bar down toward your hips.',
        'Pull your shoulder blades down and back.',
        'Hold your back level with the floor.',
        'Keep your knees tight to your chest.'
      ],
      mistakes: [
        'Bent arms - straighten them, even if that means a shorter hold.',
        'Hips hanging below your shoulders - push the bar toward your hips to lift them.',
        'Swinging into position - lift into it slowly from a still hang.',
        'Shoulders up by your ears - pull them down before you lift.'
      ],
      practice: 'End each hold when your hips start to sink or your arms start to bend. Keep the sets short and the rests long.',
      dosage: dose([4, 5], [8, 20], [90, 120], [2, 3], [2, 3]),
      goal: 20,
      nextWhen: 'Move up when every set reaches 20 seconds with straight arms and a level back.',
      safety: 'Check that your bar is fixed solidly, and stop for the day if you feel sharp pain in an elbow.'
    },
    {
      id: 'advanced-tuck-front-lever', name: 'Advanced tuck front lever', unit: 'sec', level: 3, equipment: ['bar'],
      muscles: ['lats', 'core', 'upper back', 'forearms'],
      summary: 'A tuck front lever with a flat back and your knees moved out over your hips, which makes your body a longer lever.',
      setup: [
        'Get into a tuck front lever.',
        'Flatten your back, then move your knees away from your chest until they are above your hips.'
      ],
      cues: [
        'Flatten your back until it is level like a table.',
        'Move your knees away from your chest until they are over your hips.',
        'Keep pushing the bar down toward your hips with straight arms.',
        'Pull your shoulder blades down and back.'
      ],
      mistakes: [
        'Rounded back - open your hips until your back is flat.',
        'Hips sagging - shorten the hold and push harder on the bar.',
        'Elbows bending - keep them straight or go back to the tuck.'
      ],
      practice: 'Count only the seconds with a flat, level back. If your hips drop below your shoulders, the set is over.',
      dosage: dose([4, 5], [6, 15], [90, 120], [2, 3], [2, 3]),
      goal: 15,
      nextWhen: 'Move up when every set reaches 15 seconds with a flat back and straight arms.',
      safety: 'Straight-arm pulling loads your elbows, so add hold time in small steps and stop for the day if an elbow hurts.'
    },
    {
      id: 'one-leg-front-lever', name: 'One-leg front lever', unit: 'sec', level: 4, equipment: ['bar'],
      muscles: ['lats', 'core', 'upper back', 'glutes'],
      summary: 'A front lever with one leg straight and the other tucked, the half-way step to a straight body.',
      setup: [
        'Get into an advanced tuck front lever.',
        'Straighten one leg until it is in line with your body, and keep the other knee tucked.'
      ],
      cues: [
        'Straighten one leg fully and squeeze its glute.',
        'Keep your hips open and level with your shoulders.',
        'Push the bar down toward your hips with straight arms.',
        'Swap the straight leg each set.'
      ],
      mistakes: [
        'Folding at the hips so the straight leg points up - squeeze its glute and push your hips level.',
        'Hips dropping as the leg goes out - extend it more slowly, or only part of the way.',
        'Twisting toward one side - keep both hips facing the ceiling.'
      ],
      practice: 'Swap legs each set. Extend the leg only as far as you can keep your hips level, and build the range over weeks.',
      dosage: dose([4, 5], [5, 10], [120, 180], [2, 3], [2, 3]),
      goal: 10,
      nextWhen: 'Move up when every set reaches 10 seconds on either leg with level hips.',
      safety: 'Straight-arm pulling loads your elbows, so add hold time in small steps and stop for the day if an elbow hurts.'
    },
    {
      id: 'straddle-front-lever', name: 'Straddle front lever', unit: 'sec', level: 4, equipment: ['bar'],
      muscles: ['lats', 'core', 'upper back', 'glutes'],
      summary: 'A front lever with both legs straight and spread wide, the last step before the full front lever.',
      setup: [
        'Get into an advanced tuck front lever, or lower from an upside-down hang.',
        'Straighten both legs and open them wide, in line with your body.'
      ],
      cues: [
        'Open your legs wide and lock your knees.',
        'Squeeze your glutes so there is no bend at your hips.',
        'Push the bar down toward your hips with straight arms.',
        'Keep your shoulders, hips and heels at one height.'
      ],
      mistakes: [
        'Piked hips with your feet high - squeeze your glutes and lower your legs into line.',
        'Sagging hips - shorten the hold or widen your legs.',
        'Bent arms - lock them, or go back to the one-leg version.'
      ],
      practice: 'Use wide legs and short holds at first. Bring your legs closer together only when the hold is steady.',
      dosage: dose([4, 5], [4, 10], [120, 180], [2, 3], [2, 3]),
      goal: 10,
      nextWhen: 'Move up when every set reaches 10 seconds with straight legs and level hips.',
      safety: 'Straight-arm pulling loads your elbows, so add hold time in small steps and stop for the day if an elbow hurts.'
    },
    {
      id: 'front-lever', name: 'Front lever', unit: 'sec', level: 5, equipment: ['bar'],
      muscles: ['lats', 'core', 'upper back', 'glutes'],
      summary: 'The finished skill, a straight and level body hanging face up from straight arms.',
      setup: [
        'Hang from the bar and lift to an upside-down hang with your body straight.',
        'Lower your whole body as one piece until it is level with the floor.'
      ],
      cues: [
        'Squeeze your legs together and point your toes.',
        'Push the bar down toward your hips with straight arms.',
        'Squeeze your glutes to keep your hips in line.',
        'Pull your shoulder blades down and back.'
      ],
      mistakes: [
        'Hips sagging below the line - end the set, or go back to the straddle.',
        'Piking at the hips - squeeze your glutes and push your hips up into line.',
        'Bent arms - keep them locked so your lats do the work.'
      ],
      practice: 'Lower into the hold from above, since that is easier than lifting into it. Keep holds short and stop as soon as your hips drop.',
      dosage: dose([4, 6], [3, 10], [120, 180], [1, 2], [2, 3]),
      goal: 10,
      safety: 'Straight-arm pulling loads your elbows, so add hold time in small steps and stop for the day if an elbow hurts.'
    },
    {
      id: 'muscle-up-negative', name: 'Muscle-up negative', unit: 'reps', level: 3, equipment: ['bar'],
      muscles: ['lats', 'triceps', 'chest', 'biceps'],
      summary: 'A slow lowering from the top of the bar down to a full hang, which teaches the turn-over part of the muscle-up.',
      setup: [
        'Jump or climb to a straight-arm support on top of a bar.',
        'Lean your chest over the bar.'
      ],
      cues: [
        'Lower into the bottom of a dip with your chest over the bar.',
        'Keep the bar close and let your elbows drop slowly below it.',
        'Go as slowly as you can through the middle, where your chest passes the bar.',
        'Lower all the way to a full hang.'
      ],
      mistakes: [
        'Falling through the middle - slow down exactly there, since it is the part you are training.',
        'Letting the bar drift away from your body - keep it touching your chest and stomach.',
        'Rushing the reps - take about 5 seconds for each lowering.'
      ],
      practice: 'Each rep is one slow lowering of about 5 seconds. Stop the set when you can no longer control the turn-over.',
      dosage: dose([3, 4], [2, 5], [120, 180], [1, 2], [2, 3]),
      goal: 5,
      nextWhen: 'Move up when every set reaches 5 reps of about 5 seconds each, with the turn-over under control.',
      safety: 'Use a solidly fixed bar with clear space above it, never a doorway bar.'
    },
    {
      id: 'muscle-up', name: 'Muscle-up', unit: 'reps', level: 4, equipment: ['bar'],
      muscles: ['lats', 'chest', 'triceps', 'biceps'],
      summary: 'One movement from a hang under the bar to straight arms above it, made of a high pull, a quick turn-over and a dip.',
      setup: [
        'Hang from a bar with an overhand grip, hands just wider than your shoulders.',
        'Start from a still hang, with your shoulders pulled down.'
      ],
      cues: [
        'Pull hard and fast, aiming the bar at your lower chest.',
        'Throw your elbows up and over the bar as your chest reaches it.',
        'Lean your chest over the bar and press to locked arms.',
        'Lower under control to a full hang.'
      ],
      mistakes: [
        'Pulling only to your chin - pull higher and faster, toward your lower chest.',
        'One elbow coming over first - go back to negatives until both turn over together.',
        'Swinging and kicking to get up - start each rep from a still hang.'
      ],
      practice: 'Do single reps or very small sets, fully rested. Stop when your pull slows down, because slow pulls will not get you over the bar.',
      dosage: dose([3, 5], [1, 3], [120, 180], [1, 2], [2, 3]),
      goal: 3,
      safety: 'Use a solidly fixed bar with clear space above it, never a doorway bar.'
    }
  ]);

  /* ------------------------------------------------------------------ push ---- */

  var PUSH = build('work', 'push', [
    {
      id: 'push-up', name: 'Push-up', unit: 'reps', level: 1,
      muscles: ['chest', 'triceps', 'shoulders', 'core'],
      summary: 'The basic press with a straight body, and the base for every harder push-up on the floor.',
      setup: [
        'Put your hands on the floor just wider than your shoulders.',
        'Step your feet back so your body is one straight line from head to heels.'
      ],
      cues: [
        'Lower your chest to just above the floor.',
        'Keep your elbows at about 45 degrees from your sides.',
        'Squeeze your glutes and keep your body straight.',
        'Press up until your arms are locked.'
      ],
      mistakes: [
        'Sagging hips - squeeze your glutes and tighten your stomach.',
        'Half reps - lower until your chest nearly touches the floor.',
        'Elbows flared straight out to the sides - tuck them to about 45 degrees.'
      ],
      practice: 'Use the full range on every rep and stop a rep or two before your hips start to sag.',
      dosage: dose([3, 4], [10, 20], [90, 90], [1, 2], [2, 3]),
      goal: 20,
      nextWhen: 'Move up when every set reaches 20 reps with a straight body.'
    },
    {
      id: 'diamond-push-up', name: 'Diamond push-up', unit: 'reps', level: 2,
      muscles: ['triceps', 'chest', 'shoulders'],
      summary: 'A push-up with your hands together under your chest, which shifts the work to your triceps for dips and handstand push-ups.',
      setup: [
        'Get into a push-up position with your hands together under your chest, thumbs and first fingers touching.'
      ],
      cues: [
        'Keep your elbows close to your body as you lower.',
        'Lower your chest to your hands.',
        'Keep your body in one straight line.',
        'Press up until your arms are locked.'
      ],
      mistakes: [
        'Elbows flaring out wide - brush them along your ribs.',
        'Hands too far forward, under your face - keep them under your chest.',
        'Sagging hips - squeeze your glutes.'
      ],
      practice: 'Use smooth, full reps. If your wrists complain, move your hands a few centimetres apart.',
      dosage: dose([3, 3], [10, 15], [90, 90], [1, 2], [1, 2]),
      goal: 15
    },
    {
      id: 'feet-elevated-push-up', name: 'Feet-elevated push-up', unit: 'reps', level: 2, equipment: ['box'],
      muscles: ['chest', 'shoulders', 'triceps', 'core'],
      summary: 'A push-up with your feet on a chair, which puts more of your weight onto your arms and shoulders.',
      setup: [
        'Put your hands on the floor just wider than your shoulders.',
        'Place your feet on a sturdy chair or box behind you.',
        'Make your body one straight line.'
      ],
      cues: [
        'Keep your body in one straight line from head to heels.',
        'Lower your chest to just above the floor.',
        'Keep your elbows at about 45 degrees from your sides.',
        'Press up until your arms are locked.'
      ],
      mistakes: [
        'Hips sagging toward the floor - squeeze your glutes and tighten your stomach.',
        'Hips piked up high - lower them into line with your shoulders and feet.',
        'Head reaching for the floor - lead with your chest.'
      ],
      practice: 'Use the full range on every rep and stop a rep or two before your body line breaks.',
      dosage: dose([3, 3], [10, 15], [90, 90], [1, 2], [1, 2]),
      goal: 15,
      alt: ['push-up'],
      safety: 'Put the chair against a wall so it cannot slide.'
    },
    {
      id: 'pseudo-planche-push-up', name: 'Pseudo planche push-up', unit: 'reps', level: 2,
      muscles: ['shoulders', 'chest', 'triceps', 'core'],
      summary: 'A push-up with your hands by your lower ribs and your shoulders leaned forward, which builds the pressing strength for the planche.',
      setup: [
        'Get into a push-up position with your hands turned out, level with your lower ribs.',
        'Lean forward until your shoulders are in front of your hands.'
      ],
      cues: [
        'Keep the forward lean for the whole rep.',
        'Lower your chest to the floor with your elbows close to your sides.',
        'Push the floor away at the top until your upper back rounds.',
        'Squeeze your glutes and keep your body straight.',
        'Use your knees if you cannot hold the lean on your toes.'
      ],
      mistakes: [
        'Shifting back as you press up - keep your shoulders in front of your hands.',
        'Hips piking up - squeeze your glutes and stay in one line.',
        'Elbows flaring wide - keep them brushing your ribs.',
        'Leaning so far that your wrists hurt - lean less and build it up over weeks.'
      ],
      practice: 'Keep the reps smooth and the lean the same from the first rep to the last. Stop when you can no longer hold the lean. Do them from your knees if you need to.',
      dosage: dose([3, 3], [6, 8], [120, 120], [1, 2], [2, 2]),
      goal: 8, goalPhase: 'Weeks 1–8',
      safety: 'Warm up your wrists first and lean less if they hurt.'
    },
    {
      id: 'pike-push-up', name: 'Pike push-up', unit: 'reps', level: 2,
      muscles: ['shoulders', 'triceps', 'upper back'],
      summary: 'A push-up with your hips high so that you press almost straight overhead, your main lift toward the handstand push-up.',
      setup: [
        'Start in a push-up position, then walk your feet in until your hips are high and your body makes an upside-down V.',
        'Keep your arms and legs straight.'
      ],
      cues: [
        'Lower your head to the floor in front of your hands, so head and hands make a triangle.',
        'Keep your hips high the whole time.',
        'Keep your elbows at about 45 degrees, not flared out to the sides.',
        'Take 3 seconds on the way down and 1 second on the way up.',
        'Press back up until your arms are locked.'
      ],
      mistakes: [
        'Head landing between your hands - reach it forward to make a triangle.',
        'Hips dropping so it turns into a normal push-up - walk your feet closer and keep your hips high.',
        'Elbows flaring straight out - point them back at about 45 degrees.',
        'Dropping fast - count 3 seconds down on every rep.'
      ],
      practice: 'Lower for 3 seconds on every rep and stop the set when you can no longer control the way down. Put your feet on a box once 4 sets of 10 are easy.',
      dosage: dose([3, 4], [6, 10], [120, 120], [1, 2], [2, 3]),
      goal: 15, goalPhase: 'Weeks 1–4',
      nextWhen: 'Move up when 4 sets of 10 are easy, then put your feet on a box.'
    },
    {
      id: 'elevated-pike-push-up', name: 'Elevated pike push-up', unit: 'reps', level: 3, equipment: ['box'],
      muscles: ['shoulders', 'triceps', 'upper back'],
      summary: 'A pike push-up with your feet on a chair or box, which puts most of your bodyweight onto your shoulders.',
      setup: [
        'Put your hands on the floor and your feet on a sturdy chair or box.',
        'Walk your hands back until your hips are high, close to above your shoulders.'
      ],
      cues: [
        'Lower your head to the floor in front of your hands.',
        'Keep your hips stacked high over your shoulders.',
        'Keep your elbows at about 45 degrees.',
        'Take 3 seconds on the way down.',
        'Press up until your arms are locked.'
      ],
      mistakes: [
        'Hips drifting back so it becomes a decline push-up - walk your hands closer to the chair.',
        'Head landing between your hands - reach it forward.',
        'Bouncing your head off the floor - touch down lightly and press.',
        'Feet too high too soon - raise them a little at a time.'
      ],
      practice: 'Lower for 3 seconds on every rep and keep at least one rep in reserve. Raise your feet a little at a time, from a low step to a chair to hip height.',
      dosage: dose([3, 4], [5, 10], [120, 120], [1, 2], [2, 3]),
      goal: 10, goalPhase: 'Weeks 5–8',
      nextWhen: 'Move up when every set reaches 10 reps with your feet at hip height and you can hold a wall handstand for 30 seconds.',
      alt: ['pike-push-up'],
      safety: 'Put the chair against a wall so it cannot slide, and keep a rep in reserve so you never drop onto your head.'
    },
    {
      id: 'wall-hspu-negative', name: 'Wall handstand push-up negative', unit: 'reps', level: 3, equipment: ['wall'],
      muscles: ['shoulders', 'triceps', 'upper back', 'core'],
      summary: 'A slow lowering from a wall handstand until your head touches the floor, which builds the strength for a full handstand push-up.',
      setup: [
        'Put a folded towel or thin cushion on the floor about a hand-length from a wall, where your head will land.',
        'Kick up into a handstand with your back to the wall, hands a little wider than your shoulders and about a hand-length from it.',
        'Before you add the lowering, practise the kick-up and coming down: bend at the hips and step your feet down in front of you.'
      ],
      cues: [
        'Lower yourself as slowly as you can, aiming for 5 seconds.',
        'Bring your head down in front of your hands, so head and hands make a triangle.',
        'Keep your elbows at about 45 degrees, not flared out.',
        'At the bottom, bend at the hips and step your feet down in front of you, then reset.',
        'Squeeze your glutes and keep your body tight.'
      ],
      mistakes: [
        'Dropping the last few centimetres - stop the set when you cannot slow the bottom part.',
        'Elbows flaring straight out - point them back at about 45 degrees.',
        'Resting your weight on your head - touch lightly and come down with your feet.',
        'Arching hard to lean on the wall - squeeze your glutes and pull your ribs in.'
      ],
      practice: 'Each rep is one slow lowering of about 5 seconds, then you step your feet down and reset. End the set as soon as a lowering takes less than 3 seconds.',
      dosage: dose([3, 4], [2, 4], [120, 180], [1, 2], [2, 2]),
      goal: 4, goalPhase: 'Weeks 9–12+',
      nextWhen: 'Move up when every set reaches 4 reps, each lowered for a steady 5 seconds to a light touch.',
      safety: 'Always use padding under your head and end the set early, because losing control here means dropping onto your head and neck.'
    },
    {
      id: 'wall-hspu', name: 'Wall handstand push-up', unit: 'reps', level: 4, equipment: ['wall'],
      muscles: ['shoulders', 'triceps', 'upper back', 'core'],
      summary: 'A full press from your head on the floor to locked arms in a wall handstand, the goal of the handstand push-up path.',
      setup: [
        'Put a folded towel or thin cushion on the floor next to a wall.',
        'Kick up into a handstand with your back to the wall and your hands a little wider than your shoulders.',
        'Kick up only once you can come down from a back-to-wall handstand by bending at the hips.'
      ],
      cues: [
        'Lower under control until your head touches down lightly in front of your hands.',
        'Press the floor away and drive your head back between your arms.',
        'Keep your elbows at about 45 degrees.',
        'Finish with locked arms and your shoulders pushed tall.',
        'Squeeze your glutes so your back does not arch.'
      ],
      mistakes: [
        'Bouncing off your head - touch down lightly and press from a dead stop.',
        'Stopping short at the top - lock your arms and push your shoulders up.',
        'Elbows flaring wide - keep them at about 45 degrees.',
        'Grinding a failing rep - bring your feet down instead and rest.'
      ],
      practice: 'Start with single reps and full rests. Add a rep only when every rep in the set moves at the same speed. Never grind a rep with your head near the floor.',
      dosage: dose([3, 5], [1, 5], [120, 180], [1, 2], [2, 2]),
      goal: 1, goalPhase: 'Weeks 9–12+',
      safety: 'Use padding under your head and never train to failure, because a failed rep puts your weight on your neck.'
    },
    {
      id: 'dip', name: 'Dips', unit: 'reps', level: 2, equipment: ['chairs'],
      muscles: ['chest', 'triceps', 'shoulders'],
      summary: 'A press with your whole bodyweight between two supports, which builds your chest, triceps and shoulders for every pushing skill.',
      setup: [
        'At home, stand two sturdy, heavy chairs back to back, a little wider than your hips, and grip the tops of the backrests.',
        'In the gym, use dip bars.',
        'Lock your arms, push your shoulders down and bend your knees so your feet are off the floor.'
      ],
      cues: [
        'Lean your chest slightly forward.',
        'Lower until your shoulders are just below your elbows, or as deep as still feels good.',
        'Keep your elbows pointing back, not out.',
        'Press up to locked arms and push your shoulders down at the top.'
      ],
      mistakes: [
        'Going deeper than your shoulders can take - stop the depth where they still feel good.',
        'Shoulders shrugging up to your ears - push down and keep your neck long.',
        'Cutting the range short - lower until your upper arms are about level with the floor.',
        'Swinging your legs - cross your ankles and keep still.'
      ],
      practice: 'Lean slightly forward and use the depth where your shoulders still feel good. Stop a rep or two before you would have to grind.',
      dosage: dose([3, 3], [8, 12], [120, 120], [1, 2], [1, 2]),
      goal: 15, goalPhase: 'Weeks 1–8',
      alt: ['diamond-push-up'],
      safety: 'Use heavy chairs that cannot tip or slide, and test them with part of your weight before every session.'
    },
    {
      id: 'straight-bar-dip', name: 'Straight bar dip', unit: 'reps', level: 3, equipment: ['bar'],
      muscles: ['chest', 'triceps', 'shoulders'],
      summary: 'A dip on top of a single bar, which is the finishing press of the muscle-up.',
      setup: [
        'Use a bar at about chest height, or stand on a box, and jump up to straight arms on top of the bar.',
        'Hold the bar against your hips with your hands just wider than them.'
      ],
      cues: [
        'Lean your chest forward over the bar as you lower.',
        'Let your legs come forward a little to balance you.',
        'Lower until the bar touches your lower chest.',
        'Press up to locked arms.'
      ],
      mistakes: [
        'Staying too upright - lean your chest over the bar so you stay balanced.',
        'Short range - lower until the bar reaches your lower chest.',
        'Elbows flaring out wide - keep them pointing back.'
      ],
      practice: 'Use the full range from lower chest to locked arms. Stop a rep or two before your press slows right down.',
      dosage: dose([3, 4], [5, 10], [120, 120], [1, 2], [1, 2]),
      goal: 10,
      alt: ['dip'],
      safety: 'Use a solidly fixed bar with clear space above it, never a doorway bar.'
    }
  ]);

  /* ------------------------------------------------------------------ pull ---- */

  var PULL = build('work', 'pull', [
    {
      id: 'dead-hang', name: 'Dead hang', unit: 'sec', level: 1, equipment: ['bar'],
      muscles: ['forearms', 'lats', 'shoulders'],
      summary: 'A relaxed hang from a bar with straight arms, which builds your grip and opens up your shoulders for all pulling work.',
      setup: [
        'Grip a bar overhand, hands shoulder-width apart, thumbs wrapped around it.',
        'Lift your feet and hang with straight arms.'
      ],
      cues: [
        'Wrap your thumbs around the bar and grip hard.',
        'Let your body hang long and still.',
        'Keep your ribs down and your legs together, slightly in front of you.',
        'Breathe slowly.'
      ],
      mistakes: [
        'Swinging - start from a still position and squeeze your legs together.',
        'Holding on until your grip fails - step down a few seconds before it does.',
        'Arched lower back - bring your feet slightly forward.'
      ],
      practice: 'Hang until your grip starts to open, then step down before it fails. A few short hangs across the week work better than one long fight.',
      dosage: dose([2, 3], [20, 45], [60, 60], [1, 2], [2, 4]),
      goal: 60,
      safety: 'Check that a doorway bar is seated properly before every hang.'
    },
    {
      id: 'scapular-pull-up', name: 'Scapular pull-up', unit: 'reps', level: 1, equipment: ['bar'],
      muscles: ['upper back', 'lats', 'forearms'],
      summary: 'A small pull with straight arms that moves only your shoulder blades, which teaches the start of every pull-up and keeps your shoulders healthy.',
      setup: [
        'Hang from a bar with an overhand grip and straight arms.'
      ],
      cues: [
        'Keep your arms straight the whole time.',
        'Pull your shoulder blades down and back so your body rises a few centimetres.',
        'Pause for a second at the top.',
        'Lower slowly back to a full hang.'
      ],
      mistakes: [
        'Bending your elbows - lock them, because the movement is small.',
        'Shrugging up instead of down - think of putting your shoulder blades in your back pockets.',
        'Swinging - move slowly and pause at the top.'
      ],
      practice: 'These are slow, small and controlled. Stop when you can no longer feel your shoulder blades doing the work.',
      dosage: dose([3, 3], [8, 12], [60, 60], [2, 3], [2, 3]),
      goal: 12
    },
    {
      id: 'negative-pull-up', name: 'Negative pull-up', unit: 'reps', level: 1, equipment: ['bar'],
      muscles: ['lats', 'biceps', 'upper back', 'forearms'],
      summary: 'A slow lowering from the top of a pull-up to a full hang, which builds the strength for your first pull-ups.',
      setup: [
        'Stand on a chair or box under the bar and grip it overhand.',
        'Jump or step up so your chin is over the bar.'
      ],
      cues: [
        'Start with your chin over the bar and your chest up.',
        'Lower yourself as slowly as you can, aiming for 5 seconds.',
        'Keep going until your arms are fully straight.',
        'Step back up and repeat.'
      ],
      mistakes: [
        'Dropping through the bottom half - slow down most where it feels hardest.',
        'Stopping before your arms are straight - lower all the way to a full hang.',
        'Too many tired reps - end the set when a lowering takes less than 3 seconds.'
      ],
      practice: 'Each rep is one lowering of about 5 seconds. End the set when you can no longer slow yourself down.',
      dosage: dose([3, 4], [3, 5], [120, 120], [1, 2], [2, 3]),
      goal: 5,
      nextWhen: 'Move up when every set reaches 5 reps of 5 seconds each, then try full pull-ups.',
      alt: ['table-row']
    },
    {
      id: 'pull-up', name: 'Pull-up', unit: 'reps', level: 2, equipment: ['bar'],
      muscles: ['lats', 'biceps', 'upper back', 'forearms'],
      summary: 'The basic overhand pull from a full hang until your chin is over the bar, and the base for the muscle-up and the levers.',
      setup: [
        'Grip the bar overhand, hands just wider than your shoulders.',
        'Hang with straight arms and your legs still.'
      ],
      cues: [
        'Pull your shoulder blades down first, then bend your arms.',
        'Drive your elbows down toward your ribs.',
        'Bring your chin clearly over the bar.',
        'Lower under control to a full hang.'
      ],
      mistakes: [
        'Half reps - start every rep from straight arms.',
        'Kicking or swinging to get up - keep your legs still and slightly in front of you.',
        'Chin reaching for the bar - keep your neck long and pull your chest up.',
        'Dropping down fast - take 2 seconds to lower.'
      ],
      practice: 'Count only full reps, from straight arms to chin over the bar. Stop a rep or two before your pull slows right down.',
      dosage: dose([3, 4], [6, 10], [120, 120], [1, 2], [2, 3]),
      goal: 10, goalPhase: 'Weeks 1–8',
      nextWhen: 'Move up when every set reaches 10 reps from a full hang, then pull higher, to your chest.',
      alt: ['table-row'],
      safety: 'Check that a doorway bar is seated properly before every session.'
    },
    {
      id: 'chin-up', name: 'Chin-up', unit: 'reps', level: 2, equipment: ['bar'],
      muscles: ['biceps', 'lats', 'upper back', 'forearms'],
      summary: 'A pull-up with your palms facing you, which works your biceps harder and builds elbow strength for straight-arm skills.',
      setup: [
        'Grip the bar with your palms facing you, hands shoulder-width apart.',
        'Hang with straight arms.'
      ],
      cues: [
        'Start from a full hang with straight arms.',
        'Pull your elbows down and back toward your ribs.',
        'Bring your chin over the bar.',
        'Lower under control until your arms are straight again.'
      ],
      mistakes: [
        'Stopping short at the bottom - straighten your arms fully on every rep.',
        'Swinging your legs - keep them still and slightly in front of you.',
        'Shoulders rolling forward at the top - keep your chest up.'
      ],
      practice: 'Use the full range, from a full hang to chin over the bar. Stop a rep or two before your pull slows right down.',
      dosage: dose([3, 3], [6, 10], [120, 120], [1, 2], [1, 2]),
      goal: 10,
      alt: ['table-row']
    },
    {
      id: 'chest-to-bar-pull-up', name: 'Chest-to-bar pull-up', unit: 'reps', level: 3, equipment: ['bar'],
      muscles: ['lats', 'upper back', 'biceps', 'forearms'],
      summary: 'A pull-up pulled high enough for the bar to touch your chest, which builds the height you need for the muscle-up.',
      setup: [
        'Grip the bar overhand, hands just wider than your shoulders.',
        'Hang with straight arms.'
      ],
      cues: [
        'Pull fast and hard from the first centimetre.',
        'Lean back slightly and lift your chest toward the bar.',
        'Drive your elbows down and behind you.',
        'Touch the bar to your chest, then lower under control.'
      ],
      mistakes: [
        'Reaching with your chin instead of your chest - lean back a little and lead with your chest.',
        'Swinging to gain height - start from a still hang.',
        'Slow, grinding reps - end the set when the bar stops reaching your chest.'
      ],
      practice: 'Count a rep only if the bar touches your chest. Keep the sets small, so every pull stays fast.',
      dosage: dose([3, 4], [3, 5], [120, 180], [1, 2], [2, 2]),
      goal: 5
    },
    {
      id: 'table-row', name: 'Table row', unit: 'reps', level: 1, equipment: ['table'],
      muscles: ['upper back', 'lats', 'biceps', 'forearms'],
      summary: 'A row with your body under a sturdy table or low bar, pulling your chest up to it, which stands in for pull-ups when you have no bar.',
      setup: [
        'Lie on your back under a sturdy table, or under a bar at about waist height.',
        'Grip the edge of the table, or the bar, with your hands shoulder-width apart.',
        'Straighten your body and rest your weight on your heels.'
      ],
      cues: [
        'Pull your chest up to the edge of the table.',
        'Keep your body in one straight line from head to heels.',
        'Squeeze your shoulder blades together at the top.',
        'Lower until your arms are straight.'
      ],
      mistakes: [
        'Hips sagging - squeeze your glutes and keep your body straight.',
        'Neck stretching forward - keep your chin tucked and lead with your chest.',
        'Short pulls - touch your chest to the table on every rep.'
      ],
      practice: 'Use the full range on every rep. To make it harder, straighten your legs or put your feet on a chair.',
      dosage: dose([3, 4], [8, 15], [90, 120], [1, 2], [2, 3]),
      goal: 15,
      safety: 'Test the table with part of your weight first, and never use one that is light, wobbly or glass-topped.'
    }
  ]);

  /* ------------------------------------------------------------------ legs ---- */

  var LEGS = build('work', 'legs', [
    {
      id: 'bulgarian-split-squat', name: 'Bulgarian split squat', unit: 'reps', perSide: true, level: 2, equipment: ['box'],
      muscles: ['quads', 'glutes', 'hamstrings'],
      summary: 'A single-leg squat with your back foot resting on a chair, which builds the leg strength and balance for pistol squats.',
      setup: [
        'Stand about one long stride in front of a chair or bed.',
        'Rest the top of one foot on it behind you.',
        'Stand tall with your weight on the front foot.'
      ],
      cues: [
        'Lower slowly, straight down, for about 3 seconds.',
        'Keep your front heel flat on the floor.',
        'Let your front knee travel forward over your toes.',
        'Push through the whole front foot to stand up.'
      ],
      mistakes: [
        'Pushing off the back foot - keep most of your weight on the front leg.',
        'Front heel lifting - step the front foot further forward.',
        'Knee caving inward - keep it pointing the same way as your toes.',
        'Dropping fast - take 3 seconds on the way down.'
      ],
      practice: 'Do all your reps on one leg, then the other, starting with the weaker side. Go slowly on the way down and stop a rep or two before your form goes.',
      dosage: dose([3, 3], [8, 12], [90, 90], [1, 2], [1, 2]),
      goal: 12, goalPhase: 'Weeks 1–8'
    },
    {
      id: 'single-leg-glute-bridge', name: 'Single-leg glute bridge', unit: 'reps', perSide: true, level: 1,
      muscles: ['glutes', 'hamstrings', 'lower back'],
      summary: 'A hip lift on one leg while lying on your back, which strengthens your glutes and hamstrings and balances all the squatting.',
      setup: [
        'Lie on your back with one foot flat on the floor, close to your hips.',
        'Lift the other leg off the floor.'
      ],
      cues: [
        'Push through your heel and lift your hips until your body is straight from knee to shoulder.',
        'Squeeze your glute hard at the top for 1 second.',
        'Keep your hips level, with neither side dropping.',
        'Lower slowly.'
      ],
      mistakes: [
        'Arching your lower back to get higher - stop when your hips are in line and squeeze the glute.',
        'Hips twisting - keep both hip bones pointing at the ceiling.',
        'Pushing through your toes - press through your heel.'
      ],
      practice: 'Pause for a full second at the top of every rep. Do all your reps on one side, then the other.',
      dosage: dose([3, 3], [10, 15], [60, 60], [1, 2], [1, 2]),
      goal: 15
    },
    {
      id: 'assisted-pistol-squat', name: 'Assisted pistol squat', unit: 'reps', perSide: true, level: 2, equipment: ['doorframe'],
      muscles: ['quads', 'glutes', 'hip flexors'],
      summary: 'A one-leg squat to full depth while you hold a door frame for balance, the first step toward the pistol squat.',
      setup: [
        'Stand facing the edge of a door frame and hold it at about waist height.',
        'Lift one leg straight out in front of you.'
      ],
      cues: [
        'Sit back and down slowly on one leg, as deep as you can.',
        'Keep your standing heel flat on the floor.',
        'Keep the other leg straight out in front, off the floor.',
        'Stand up using your leg, with your hands helping as little as possible.'
      ],
      mistakes: [
        'Pulling yourself up with your arms - loosen your grip to fingertips.',
        'Heel lifting off the floor - sit back more, and loosen your ankles with the deep squat hold.',
        'Dropping into the bottom - take 3 seconds on the way down.',
        'Knee caving inward - keep it pointing the same way as your toes.'
      ],
      practice: 'Use your hands for balance, not for lifting, and use less of them each week. Take 3 seconds on the way down.',
      dosage: dose([3, 3], [6, 10], [90, 90], [1, 2], [1, 2]),
      goal: 10,
      nextWhen: 'Move up when every set reaches 10 reps on each leg with only a light fingertip hold.',
      alt: ['box-pistol-squat'],
      safety: 'Hold a fixed door frame or post, never a door or its handle, which can swing.'
    },
    {
      id: 'box-pistol-squat', name: 'Box pistol squat', unit: 'reps', perSide: true, level: 2, equipment: ['box'],
      muscles: ['quads', 'glutes', 'hip flexors'],
      summary: 'A one-leg squat down to a chair and back up without your hands, which builds strength through a range you can deepen over time.',
      setup: [
        'Stand on one leg in front of a sturdy chair or box, with your back to it.',
        'Hold the other leg out in front and reach your arms forward.'
      ],
      cues: [
        'Sit back slowly until you touch the chair lightly.',
        'Keep your standing heel flat and your knee in line with your toes.',
        'Stand up without rocking or pushing off with your hands.',
        'Reach your arms forward to balance.'
      ],
      mistakes: [
        'Dropping onto the chair - lower for 3 seconds and touch it lightly.',
        'Rocking forward to stand up - pause on the chair, then drive straight up.',
        'Knee caving inward - push it out over your toes.',
        'Seat too low too soon - lower the height a little at a time.'
      ],
      practice: 'Touch the seat lightly, without resting on it. When your sets feel easy, use a lower seat.',
      dosage: dose([3, 3], [5, 8], [90, 120], [1, 2], [1, 2]),
      goal: 8,
      nextWhen: 'Move up when every set reaches 8 reps on each leg to a seat at knee height or lower.',
      alt: ['assisted-pistol-squat'],
      safety: 'Use a chair that cannot slide, with its back against a wall.'
    },
    {
      id: 'pistol-squat', name: 'Pistol squat', unit: 'reps', perSide: true, level: 3,
      muscles: ['quads', 'glutes', 'hip flexors', 'core'],
      summary: 'A full-depth squat on one leg with the other leg held straight out in front, the goal of the pistol squat path.',
      setup: [
        'Stand on one leg with the other leg held straight out in front.',
        'Reach your arms forward as a counterweight.'
      ],
      cues: [
        'Sit back and down slowly until your hamstring rests on your calf.',
        'Keep your whole foot flat on the floor.',
        'Keep your free leg straight and off the floor.',
        'Drive up through the middle of your foot without bouncing.'
      ],
      mistakes: [
        'Heel lifting - loosen your ankles with the deep squat hold, or put a book under your heel for now.',
        'Falling backwards at the bottom - reach your arms and chest further forward.',
        'Knee caving inward - keep it over your toes.',
        'Bouncing out of the bottom - pause for a moment, then stand.'
      ],
      practice: 'Start each set with your weaker leg and match the reps on the other. Stop when you can no longer control the way down.',
      dosage: dose([3, 4], [2, 5], [120, 120], [1, 2], [1, 2]),
      goal: 5, goalPhase: 'Weeks 5–12+',
      alt: ['box-pistol-squat'],
      safety: 'Sharp pain at the front of your knee means go back a step and shorten the range.'
    }
  ]);

  /* ------------------------------------------------------------------ core ---- */

  var CORE = build('work', 'core', [
    {
      id: 'hollow-body-hold', name: 'Hollow body hold', unit: 'sec', level: 1,
      muscles: ['core', 'hip flexors', 'quads'],
      summary: 'A hold on your back with your lower back pressed into the floor and your arms and legs lifted, the body shape used in handstands, levers and planches.',
      setup: [
        'Lie on your back with your arms by your sides and your legs straight.',
        'Press your lower back flat into the floor.',
        'Lift your shoulders and legs a little way off the floor, and reach your arms overhead if you can.'
      ],
      cues: [
        'Press your lower back into the floor and keep it there.',
        'Lift your shoulder blades just off the floor.',
        'Keep your legs straight, together and low.',
        'Tuck your chin slightly and keep breathing.'
      ],
      mistakes: [
        'Lower back lifting off the floor - raise your legs higher or bend your knees until it stays down.',
        'Chin poking up at the ceiling - tuck it slightly.',
        'Holding your breath - take small, steady breaths.'
      ],
      practice: 'The hold only counts while your lower back is pressed into the floor. Make it easier by bending your knees or keeping your arms by your sides.',
      dosage: dose([3, 3], [20, 30], [45, 45], [1, 2], [2, 4]),
      goal: 30, goalPhase: 'Weeks 1–8',
      nextWhen: 'Move up when all 3 sets reach 30 seconds with your lower back flat, then add a gentle rock.'
    },
    {
      id: 'hollow-body-rock', name: 'Hollow body rock', unit: 'reps', level: 2,
      muscles: ['core', 'hip flexors', 'quads'],
      summary: 'A hollow body hold rocked gently back and forth, which tests whether you can keep the shape while you move.',
      setup: [
        'Get into a hollow body hold with your arms overhead.'
      ],
      cues: [
        'Hold the hollow shape and rock gently from your shoulders to your hips.',
        'Keep your body stiff, like the curved runner of a rocking chair.',
        'Keep your lower back rounded and your ribs pulled down.',
        'Start the rock with one small push, not by kicking your legs.'
      ],
      mistakes: [
        'Body folding and unfolding - freeze the shape and rock as one piece.',
        'Lower back flattening with a thud - make the rock smaller.',
        'Kicking your legs to keep moving - stay stiff and let the rock fade.'
      ],
      practice: 'One rock forward and back is one rep. Stop when you can no longer hold the shape.',
      dosage: dose([3, 3], [10, 20], [45, 45], [1, 2], [1, 3]),
      goal: 20
    },
    {
      id: 'arch-body-hold', name: 'Arch body hold', unit: 'sec', level: 1,
      muscles: ['lower back', 'glutes', 'upper back', 'hamstrings'],
      summary: 'A superman hold, face down with your chest and legs lifted, which strengthens the back of your body to balance the hollow work.',
      setup: [
        'Lie face down with your arms stretched overhead and your legs straight.'
      ],
      cues: [
        'Lift your chest, arms and legs off the floor together.',
        'Squeeze your glutes and your upper back.',
        'Keep your legs straight and your feet together.',
        'Look at the floor just ahead of you to keep your neck long.'
      ],
      mistakes: [
        'Cranking your head back - look at the floor just in front of you.',
        'Bent knees - straighten your legs and lift from your glutes.',
        'Only your lower back working - squeeze your glutes and pull your shoulder blades together.'
      ],
      practice: 'Lift only as high as you can hold without pinching your lower back. If arms overhead is too hard, hold them by your sides.',
      dosage: dose([3, 3], [20, 30], [45, 45], [1, 2], [2, 3]),
      goal: 30
    },
    {
      id: 'hanging-knee-raise', name: 'Hanging knee raise', unit: 'reps', level: 2, equipment: ['bar'],
      muscles: ['core', 'hip flexors', 'forearms'],
      summary: 'A knee lift while you hang from a bar, which builds the lower stomach and hip strength for L-sits and levers.',
      setup: [
        'Hang from a bar with an overhand grip and straight arms.',
        'Pull your shoulders down a little and keep your body still.'
      ],
      cues: [
        'Lift your knees toward your chest.',
        'Curl your hips up at the top, so your lower back rounds.',
        'Lower your legs slowly, all the way down.',
        'Stay still between reps, with no swinging.'
      ],
      mistakes: [
        'Swinging - pause at the bottom of every rep and lower more slowly.',
        'Lifting only your knees - curl your hips up toward your ribs as well.',
        'Dropping your legs - take 2 seconds to lower them.'
      ],
      practice: 'Every rep starts from a still hang. Stop when you start to swing or your grip starts to open.',
      dosage: dose([3, 3], [8, 12], [60, 60], [1, 2], [1, 3]),
      goal: 15,
      alt: ['lying-leg-raise']
    },
    {
      id: 'lying-leg-raise', name: 'Lying leg raise', unit: 'reps', level: 1,
      muscles: ['core', 'hip flexors', 'quads'],
      summary: 'A straight-leg lift while lying on your back, which trains the same muscles as hanging knee raises without a bar.',
      setup: [
        'Lie on your back with your legs straight and your hands on the floor by your hips.',
        'Press your lower back into the floor.'
      ],
      cues: [
        'Lift your straight legs until they point at the ceiling.',
        'Curl your hips slightly off the floor at the top.',
        'Lower your legs slowly and stop just above the floor.',
        'Keep your lower back pressed down as your legs lower.'
      ],
      mistakes: [
        'Lower back arching as your legs come down - stop the lowering higher up, or bend your knees.',
        'Swinging your legs up fast - lift them smoothly.',
        'Feet resting on the floor between reps - stop just above it.'
      ],
      practice: 'Lower your legs only as far as your lower back stays on the floor. Stop the set when it starts to lift.',
      dosage: dose([3, 3], [10, 15], [60, 60], [1, 2], [1, 3]),
      goal: 15
    }
  ]);

  /* ------------------------------------------------------------------ warm-up & mobility drills ---- */
  /* Drills are ticked off, not logged. Their dosage is a rough guide only (see the header). */

  var EASY = [4, 5];

  var MOBILITY = build('drill', 'mobility', [
    {
      id: 'wrist-circles', name: 'Wrist circles', unit: 'reps', level: 1,
      muscles: ['wrists', 'forearms'],
      summary: 'Slow circles with your wrists, to warm them up before any work on your hands.',
      setup: ['Stand or kneel, and clasp your hands together or make loose fists.'],
      cues: [
        'Draw slow, full circles with your wrists.',
        'Go to the comfortable end of the movement in every direction.',
        'Do the same number each way.'
      ],
      mistakes: [
        'Rushing through tiny circles - slow down and make them as big as you can.',
        'Skipping one direction - count the same number each way.'
      ],
      practice: 'Slow, full circles, 20 each way. This should feel easy and never painful.',
      dosage: dose([1, 1], [20, 20], [0, 0], EASY, [3, 7])
    },
    {
      id: 'wrist-rocks', name: 'Wrist rocks on all fours', unit: 'reps', level: 1,
      muscles: ['wrists', 'forearms'],
      summary: 'Gentle rocking over your hands on all fours, which loads your wrists a little before they have to carry your whole weight.',
      setup: ['Kneel on all fours with your hands flat under your shoulders, fingers pointing forward.'],
      cues: [
        'Rock your shoulders forward over your fingers and back again, with your arms straight.',
        'Turn your fingers out to the sides and rock from side to side.',
        'Turn your fingers to point back at your knees and rock gently back toward your heels.',
        'Keep your palms flat on the floor.'
      ],
      mistakes: [
        'Forcing the stretch - go only as far as a mild pull.',
        'Heels of your hands lifting - keep your palms flat and rock less far.'
      ],
      practice: 'Do 10 slow rocks in each of the three hand positions. Add a few extra before planche work.',
      dosage: dose([1, 1], [10, 10], [0, 0], EASY, [3, 7])
    },
    {
      id: 'palm-lifts', name: 'Palm lifts', unit: 'reps', level: 1,
      muscles: ['wrists', 'forearms'],
      summary: 'A lift of your palms while your fingers stay on the floor, which strengthens the muscles that protect your wrists in handstand and planche work.',
      setup: ['Kneel on all fours with your hands flat under your shoulders.'],
      cues: [
        'Press through your fingers and lift your palms off the floor.',
        'Keep all your fingers and knuckles down.',
        'Lower your palms slowly.'
      ],
      mistakes: [
        'Fingers curling up - keep them long and flat.',
        'Bouncing through the reps - pause at the top of each one.'
      ],
      practice: 'Do 10 slow reps. Lean a little more weight onto your hands as it gets easier.',
      dosage: dose([1, 1], [10, 10], [0, 0], EASY, [3, 7])
    },
    {
      id: 'arm-circles', name: 'Arm circles + band pull-aparts', unit: 'reps', level: 1, equipment: ['band'],
      muscles: ['shoulders', 'upper back'],
      summary: 'Big arm circles followed by band pull-aparts, to loosen your shoulders and wake up your upper back.',
      setup: [
        'Stand tall with your arms by your sides.',
        'For the pull-aparts, hold a light band in front of you at chest height with straight arms.'
      ],
      cues: [
        'Swing your arms in big, slow circles, forwards and then backwards.',
        'Pull the band apart until it touches your chest, squeezing your shoulder blades together.',
        'Keep your ribs down and your neck relaxed.'
      ],
      mistakes: [
        'Small, fast circles - make them big and slow.',
        'Shrugging as you pull the band - keep your shoulders down, away from your ears.'
      ],
      practice: 'Do 15 circles each way and 15 pull-aparts. If you have no band, do the pull-apart movement with empty hands and squeeze hard.',
      dosage: dose([1, 1], [15, 15], [0, 0], EASY, [3, 7])
    },
    {
      id: 'scapular-push-up', name: 'Scapular push-up', unit: 'reps', level: 1,
      muscles: ['shoulders', 'upper back', 'core'],
      summary: 'A push-up position in which only your shoulder blades move, which teaches the pushed-apart shoulder position used in planche work.',
      setup: ['Get into a push-up position with your arms locked.'],
      cues: [
        'Keep your arms straight the whole time.',
        'Let your chest sink so your shoulder blades come together.',
        'Push the floor away until your shoulder blades spread apart and your upper back rounds.'
      ],
      mistakes: [
        'Bending your elbows - lock them, because only your shoulder blades move.',
        'Hips sagging or bobbing - keep your body still and straight.'
      ],
      practice: 'Do 2 sets of 10 slow reps with 30 seconds between them. Pause for a second in the pushed-apart position.',
      dosage: dose([2, 2], [10, 10], [30, 30], EASY, [3, 7])
    },
    {
      id: 'downward-dog', name: 'Downward dog stretch', unit: 'sec', level: 1,
      muscles: ['shoulders', 'hamstrings', 'calves'],
      summary: 'An upside-down V stretch that opens your shoulders and the backs of your legs.',
      setup: ['Start on all fours, then lift your hips up and back until your body makes an upside-down V.'],
      cues: [
        'Push your chest toward your feet.',
        'Keep your arms straight and your head between them.',
        'Bend your knees a little if your back rounds.'
      ],
      mistakes: [
        'Rounded upper back - bend your knees and push your chest through.',
        'Weight dumped onto your wrists - push your hips up and back.'
      ],
      practice: 'Hold for 30 seconds and breathe slowly. It should feel like a stretch, not a strain.',
      dosage: dose([1, 1], [30, 30], [0, 0], EASY, [3, 7])
    },
    {
      id: 'wrist-stretch', name: 'Wrist stretches', unit: 'sec', level: 1,
      muscles: ['wrists', 'forearms'],
      summary: 'Gentle stretches for both sides of your forearms, to finish a session spent on your hands.',
      setup: ['Kneel on all fours.'],
      cues: [
        'Place your palms down with your fingers pointing back at your knees, and ease your hips back.',
        'Turn your hands over so the backs rest on the floor, fingers toward your knees, and ease back again.',
        'Keep your elbows straight and the stretch mild.'
      ],
      mistakes: [
        'Pushing into pain - back off to a mild pull.',
        'Bouncing - hold still and breathe.'
      ],
      practice: 'Hold each position for 30 seconds. Keep the stretch mild, especially with the backs of your hands on the floor.',
      dosage: dose([1, 1], [30, 30], [0, 0], EASY, [3, 7])
    },
    {
      id: 'doorway-chest-stretch', name: 'Doorway chest stretch', unit: 'sec', perSide: true, level: 1, equipment: ['doorframe'],
      muscles: ['chest', 'shoulders'],
      summary: 'A stretch for your chest and the front of your shoulder against a door frame, to undo all the pushing.',
      setup: ['Stand in a doorway and put one forearm on the frame, with your elbow at shoulder height.'],
      cues: [
        'Step through the doorway with the leg on the same side.',
        'Turn your chest gently away from the arm.',
        'Keep your shoulder down, away from your ear.'
      ],
      mistakes: [
        'Arching your lower back - keep your ribs down and step through instead.',
        'Shoulder hunching up - lower your elbow a little.'
      ],
      practice: 'Hold for 30 seconds on each side. Breathe out slowly and let the stretch come to you.',
      dosage: dose([1, 1], [30, 30], [0, 0], EASY, [3, 7])
    },
    {
      id: 'childs-pose', name: "Child's pose", unit: 'sec', level: 1,
      muscles: ['lats', 'lower back', 'shoulders'],
      summary: 'A resting stretch for your back, lats and shoulders, to end the session.',
      setup: ['Kneel and sit back on your heels, with your knees a little apart.'],
      cues: [
        'Reach your arms forward along the floor.',
        'Let your chest sink toward the floor.',
        'Breathe slowly into your back.'
      ],
      mistakes: [
        'Hips lifting off your heels - sit back first, then reach.',
        'Tense shoulders - let them soften with each breath out.'
      ],
      practice: 'Hold for 30 seconds or longer. This is rest, so let everything relax.',
      dosage: dose([1, 1], [30, 30], [0, 0], EASY, [3, 7])
    },
    {
      id: 'deep-squat-hold', name: 'Deep squat hold', unit: 'sec', level: 1,
      muscles: ['glutes', 'calves', 'lower back'],
      summary: 'A relaxed hold at the bottom of a squat, which loosens your hips and ankles for pistol squats.',
      setup: [
        'Stand with your feet a little wider than your hips, toes turned out slightly.',
        'Squat all the way down with your heels on the floor.'
      ],
      cues: [
        'Keep your heels down and your chest up.',
        'Push your knees out gently with your elbows.',
        'Hold on to a door frame if you tip backwards.'
      ],
      mistakes: [
        'Heels lifting - hold on to something, or put a book under your heels.',
        'Collapsing forward - lift your chest and breathe.'
      ],
      practice: 'Sit in the squat for 2 to 3 minutes in total, standing up for a break whenever you need one.',
      dosage: dose([1, 1], [120, 180], [0, 0], EASY, [3, 7])
    },
    {
      id: 'pigeon-stretch', name: 'Pigeon stretch', unit: 'sec', perSide: true, level: 1,
      muscles: ['glutes', 'hip flexors', 'lower back'],
      summary: 'A hip stretch with one leg folded in front of you and the other stretched out behind.',
      setup: [
        'From all fours, bring one knee forward behind the hand on the same side, with your shin angled across your body.',
        'Slide the other leg straight back.'
      ],
      cues: [
        'Keep your hips square to the floor.',
        'Walk your hands forward and lower your chest as far as is comfortable.',
        'Breathe slowly and let your hip sink.'
      ],
      mistakes: [
        'Rolling onto the hip of the front leg - prop that hip on a cushion and stay level.',
        'Pain in the front knee - bring that foot closer to your hip, or stretch lying on your back instead.'
      ],
      practice: 'Hold for about 90 seconds on each side. You should feel it in the outside of the front hip, never in the knee.',
      dosage: dose([1, 1], [60, 90], [0, 0], EASY, [2, 7]),
      safety: 'Ease out of the stretch if you feel anything in your front knee.'
    },
    {
      id: 'thread-the-needle', name: 'Thread the needle', unit: 'reps', perSide: true, level: 1,
      muscles: ['upper back', 'shoulders', 'lats'],
      summary: 'A gentle twist on all fours that loosens your upper back and the backs of your shoulders.',
      setup: ['Kneel on all fours with your hands under your shoulders.'],
      cues: [
        'Slide one arm under your body, palm up, until that shoulder rests on the floor.',
        'Pause, then reach the same arm up toward the ceiling and follow it with your eyes.',
        'Keep your hips still above your knees.'
      ],
      mistakes: [
        'Hips swaying to the side - keep them stacked over your knees.',
        'Rushing - pause for a breath at each end.'
      ],
      practice: 'Do 8 to 10 slow reps on each side, pausing for a breath at each end.',
      dosage: dose([1, 1], [8, 10], [0, 0], EASY, [2, 7])
    },
    {
      id: 'easy-walk', name: 'Easy walk', unit: 'sec', level: 1,
      muscles: ['glutes', 'calves', 'quads'],
      summary: 'A relaxed walk on your rest day, to keep you moving without adding training stress.',
      setup: ['Put on comfortable shoes and head outside if you can.'],
      cues: [
        'Walk at a pace where you could chat easily.',
        'Let your arms swing and keep your shoulders loose.',
        'Keep it to 20 to 30 minutes.'
      ],
      mistakes: [
        'Turning it into a workout - slow down if you are breathing hard.',
        'Skipping it because it feels too easy - gentle movement helps you recover.'
      ],
      practice: 'Just move for 20 to 30 minutes. This is recovery, so there is nothing to push.',
      dosage: dose([1, 1], [1200, 1800], [0, 0], EASY, [1, 7])
    }
  ]);

  var EXERCISES = [].concat(SKILL, PUSH, PULL, LEGS, CORE, MOBILITY);

  /* ------------------------------------------------------------------ paths ---- */

  var PATHS = [
    {
      id: 'hspu', name: 'Handstand push-up',
      tagline: 'Press your whole bodyweight overhead, upside down.',
      summary: 'A handstand push-up is a full press with your feet against a wall: you lower until your head touches the floor, then press back to straight arms. It needs strong shoulders and triceps, and enough comfort upside down to stay tight while you press.',
      timeline: 'With a solid overhead press behind you, expect 3 to 6 months to your first wall handstand push-up. Lighter people often get there sooner, and taller or heavier people can take up to a year.',
      equipment: ['wall', 'box'],
      prerequisites: [
        { text: '10 strict push-ups', exerciseId: 'push-up' },
        { text: 'A 30 second box pike hold with no shoulder or wrist pain', exerciseId: 'box-pike-hold' },
        { text: 'Wrists that can take your weight on flat palms', exerciseId: null }
      ],
      howToTrain: [
        'Do it first after your warm-up on a pushing day, while your shoulders are fresh.',
        'Do 3 to 4 sets and leave 1 to 2 reps in reserve. Never grind a rep with your head near the floor.',
        'Rest 2 to 3 minutes between sets.',
        'Train it 2 to 3 times a week with a rest day between, and keep one of those sessions light.',
        'Lower for 3 seconds on every rep. The slow way down is where the strength comes from.'
      ],
      frequency: { perWeek: [2, 3], restDays: 1 },
      steps: [
        {
          exerciseId: 'pike-push-up',
          standard: '4 sets of 10 feel easy, each rep lowered for 3 seconds with your head touching down in front of your hands.',
          dosage: dose([3, 4], [6, 10], [120, 120], [1, 2]),
          tip: 'Picture your head and hands as the three corners of a triangle on the floor.'
        },
        {
          exerciseId: 'elevated-pike-push-up',
          standard: 'Every set reaches 10 reps with your feet at hip height, and you can hold a wall handstand for 30 seconds.',
          dosage: dose([3, 4], [5, 10], [120, 120], [1, 2]),
          tip: 'Raise your feet a little at a time. Higher feet put more of your weight on your arms.'
        },
        {
          exerciseId: 'wall-hspu-negative',
          standard: 'Every set reaches 4 reps, each lowered for a steady 5 seconds until your head touches down lightly.',
          dosage: dose([3, 4], [2, 4], [120, 180], [1, 2]),
          tip: 'Put a folded towel under your head, and come down from the wall with your feet rather than by collapsing.'
        },
        {
          exerciseId: 'wall-hspu',
          standard: 'You own it at 1 clean rep. Build to 3 sets of 5 before you look for anything harder.',
          dosage: dose([3, 5], [1, 5], [120, 180], [1, 2]),
          tip: 'Start with single reps. Add a rep only when the last one moves as fast as the first.'
        }
      ],
      support: ['box-pike-hold', 'wall-handstand-hold', 'dip'],
      placement: [
        { q: 'Can you do 10 push-ups in a row with a straight body?', yes: 0 },
        { q: 'Can you do 4 sets of 10 pike push-ups, each lowered for 3 seconds with your head touching down in front of your hands?', yes: 1 },
        { q: 'Can you do 3 sets of 10 pike push-ups with your feet at hip height, and hold a chest-to-wall handstand for 30 seconds?', yes: 2 },
        { q: 'Can you lower from a wall handstand to your head, taking 5 seconds, 4 times in a row?', yes: 3 }
      ],
      safety: [
        'Never go to failure upside down. If a rep stalls, bring your feet down instead of dropping onto your head.',
        'Put a folded towel or cushion under your head and touch down lightly. Your neck should never take your weight.',
        'Sharp wrist, elbow or shoulder pain, or pain still there the next day, means cut back.'
      ]
    },
    {
      id: 'planche', name: 'Planche',
      tagline: 'Hold your whole body level on straight arms.',
      summary: 'The planche is a hold with your body level with the floor, carried only by your hands, with your arms locked straight. It asks for very strong shoulders, tough wrists and elbows, and a tight body line. It is one of the hardest holds in calisthenics.',
      timeline: 'A 10 second tuck planche usually takes 3 to 9 months of steady straight-arm work. A straddle planche takes most people 2 to 3 years of steady practice, and a full planche often longer, especially if you are tall or heavy.',
      equipment: [],
      prerequisites: [
        { text: '15 strict push-ups', exerciseId: 'push-up' },
        { text: 'A 30 second hollow body hold', exerciseId: 'hollow-body-hold' },
        { text: 'Wrists that are pain-free in a push-up position after a warm-up', exerciseId: null }
      ],
      howToTrain: [
        'Do planche work first after your warm-up, straight after extra wrist rocks. Fresh wrists and shoulders matter here.',
        'Do 4 to 5 short holds and end each one 2 to 3 seconds before your form would break. Bent elbows or sagging hips mean the set is over.',
        'Rest 90 seconds to 3 minutes between holds.',
        'Train it 2 times a week, 3 at most, with a rest day between. Tendons adapt more slowly than muscles.',
        'Keep the planche lean and pseudo planche push-ups in your week at every step.'
      ],
      frequency: { perWeek: [2, 3], restDays: 1 },
      steps: [
        {
          exerciseId: 'frog-stand',
          standard: 'Every set reaches 20 seconds and the balance feels easy.',
          dosage: dose([3, 4], [10, 20], [60, 90], [1, 2]),
          tip: 'If you cannot yet hold a 20 second planche lean, build that first alongside short frog stands. Look at a spot a hand-length in front of your fingers and tip forward slowly.'
        },
        {
          exerciseId: 'tuck-planche',
          standard: 'Every set reaches 15 seconds with locked arms and your hips at shoulder height.',
          dosage: dose([4, 5], [5, 15], [90, 120], [2, 3]),
          tip: 'Your knees come off your elbows here. Start with holds of 3 to 5 seconds and add a second at a time.'
        },
        {
          exerciseId: 'advanced-tuck-planche',
          standard: 'Every set reaches 15 seconds with a flat back and locked arms.',
          dosage: dose([4, 5], [5, 15], [120, 180], [2, 3]),
          tip: 'Flatten your back first, then let your knees move back from your chest. Expect your hold time to halve.'
        },
        {
          exerciseId: 'straddle-planche',
          standard: 'Every set reaches 10 seconds with straight legs and your hips level with your shoulders.',
          dosage: dose([4, 6], [3, 10], [120, 180], [1, 2]),
          tip: 'The wider you open your legs, the lighter it feels. Narrow the straddle over months.'
        },
        {
          exerciseId: 'full-planche',
          standard: 'You own it at a 5 second hold with your legs together and your body level.',
          dosage: dose([4, 6], [2, 5], [150, 180], [1, 2]),
          tip: 'Bring your legs together a little at a time from the straddle. Film yourself from the side to check your hips.'
        }
      ],
      support: ['planche-lean', 'pseudo-planche-push-up', 'hollow-body-hold'],
      placement: [
        { q: 'Can you hold a planche lean for 20 seconds with locked arms and your shoulders in front of your hands?', yes: 0 },
        { q: 'Can you hold a frog stand for 20 seconds?', yes: 1 },
        { q: 'Can you hold a tuck planche for 15 seconds with locked arms?', yes: 2 },
        { q: 'Can you hold an advanced tuck planche, back flat, for 15 seconds?', yes: 3 },
        { q: 'Can you hold a straddle planche for 10 seconds?', yes: 4 }
      ],
      safety: [
        'Warm up your wrists every time and add extra wrist rocks before planche work. Sore wrists are the most common reason people stall.',
        'Straight-arm work loads your elbows and biceps tendons. Add lean or hold time in small steps, and only one of them in any week.',
        'Sharp wrist or elbow pain, or pain still there the next day, means cut back.'
      ]
    },
    {
      id: 'lsit', name: 'L-sit',
      tagline: 'Lift your legs and hold them level in front of you.',
      summary: 'In the L-sit you hold yourself up on straight arms with your legs straight out in front, level with your hips. It needs shoulders that push down hard, a strong core and hips, and hamstrings loose enough to keep your knees locked.',
      timeline: 'Most strong beginners hold a 20 second tuck L-sit within 4 to 8 weeks and a 10 second full L-sit in 3 to 4 months. The V-sit takes a year or more.',
      equipment: ['chairs', 'parallettes'],
      prerequisites: [
        { text: '10 strict push-ups', exerciseId: 'push-up' },
        { text: 'A 20 second hollow body hold', exerciseId: 'hollow-body-hold' }
      ],
      howToTrain: [
        'Do it early in the session, after your warm-up, as a skill. Quality matters more than time.',
        'Do 4 to 5 holds and end each one 2 to 3 seconds before your shoulders rise or your feet drop.',
        'Rest 60 to 90 seconds between holds.',
        'Train it 2 to 3 times a week with a rest day between.',
        'Use two sturdy chairs or parallettes at first. The floor gives you less room and is harder.'
      ],
      frequency: { perWeek: [2, 3], restDays: 1 },
      steps: [
        {
          exerciseId: 'support-hold',
          standard: 'All 3 sets reach 30 seconds with locked arms and your shoulders pushed down.',
          dosage: dose([3, 3], [20, 30], [60, 60], [1, 2]),
          tip: 'Make your neck long. If your shoulders creep toward your ears, the set is over.'
        },
        {
          exerciseId: 'tuck-l-sit',
          standard: 'Every set reaches 20 seconds with locked arms and your feet clear of the floor.',
          dosage: dose([4, 5], [10, 20], [60, 90], [2, 3]),
          tip: 'Pull your knees as high as you can. High knees make it easier to keep your hips forward.'
        },
        {
          exerciseId: 'one-leg-l-sit',
          standard: 'Every set reaches 15 seconds on either leg with the knee locked.',
          dosage: dose([4, 5], [8, 15], [60, 90], [2, 3]),
          tip: 'Swap the straight leg each set. Point your toes and squeeze the thigh to hold off cramp.'
        },
        {
          exerciseId: 'l-sit',
          standard: 'Every set reaches 20 seconds with locked knees and your heels level with your hips.',
          dosage: dose([4, 5], [5, 20], [60, 90], [2, 3]),
          tip: 'Cramp in the front of your thighs is normal at first. Shake it out and keep the sets short.'
        },
        {
          exerciseId: 'v-sit',
          standard: 'You own it at a 10 second hold with your feet clearly above your hips.',
          dosage: dose([4, 6], [3, 10], [90, 120], [2, 3]),
          tip: 'Lean back a little and push your hips forward between your arms as your feet rise.'
        }
      ],
      support: ['hollow-body-hold', 'hanging-knee-raise', 'lying-leg-raise'],
      placement: [
        { q: 'Can you hold yourself up on straight arms between two chairs for 30 seconds?', yes: 1 },
        { q: 'Can you hold a tuck L-sit for 20 seconds?', yes: 2 },
        { q: 'Can you hold a one-leg L-sit for 15 seconds on each leg?', yes: 3 },
        { q: 'Can you hold a full L-sit for 20 seconds with straight knees?', yes: 4 }
      ],
      safety: [
        'Use chairs that cannot slide or tip. Put them on a non-slip floor and test them before you put your weight on them.',
        'Sharp wrist or elbow pain means stop. Parallettes, or hands turned out slightly, are easier on the wrists.'
      ]
    },
    {
      id: 'handstand', name: 'Handstand',
      tagline: 'Balance upside down on your hands.',
      summary: 'A handstand is a straight, stacked body balanced on your hands. It is mostly a skill: your shoulders need the strength to hold you, but the real work is spending enough calm time upside down for your balance to learn.',
      timeline: 'A 60 second chest-to-wall hold usually takes 2 to 4 months. A steady 30 second freestanding handstand takes most adults 6 to 18 months of short, regular practice.',
      equipment: ['wall', 'box'],
      prerequisites: [
        { text: '10 strict push-ups', exerciseId: 'push-up' },
        { text: 'A 30 second hollow body hold', exerciseId: 'hollow-body-hold' },
        { text: 'Wrists that bend back to a right angle without pain', exerciseId: null }
      ],
      howToTrain: [
        'Practise early in the session while you are fresh. Balance work goes badly when you are tired.',
        'Short, tidy holds beat long, shaky ones. Come down while your shoulders are still pushed tall.',
        'Rest 60 seconds to 2 minutes between holds, until your shoulders and wrists feel ready again.',
        'Little and often works best: 5 to 10 minutes, 2 to 4 days a week. Take a day off whenever your wrists feel sore.',
        'Learn how to come down before you go up: step your feet down the wall first, and later practise turning out to the side.'
      ],
      frequency: { perWeek: [2, 4], restDays: 0 },
      steps: [
        {
          exerciseId: 'box-pike-hold',
          standard: 'Every set reaches 30 seconds with your hips over your shoulders, and you feel calm upside down.',
          dosage: dose([3, 4], [20, 30], [60, 60], [1, 2]),
          tip: 'Walk your hands closer to the chair until your back is close to upright.'
        },
        {
          exerciseId: 'wall-walk',
          standard: 'Every set reaches 5 walks that finish with your chest close to the wall and a controlled walk back down.',
          dosage: dose([3, 4], [2, 5], [90, 120], [1, 2]),
          tip: 'Go only as high as you can walk back down from. Add height over several sessions.'
        },
        {
          exerciseId: 'wall-handstand-hold',
          standard: 'A 60 second hold, chest to the wall, with only your toes touching.',
          dosage: dose([3, 4], [20, 60], [90, 120], [1, 2]),
          tip: 'Push the floor away until your shoulders reach your ears, and squeeze your glutes to keep your back flat.'
        },
        {
          exerciseId: 'freestanding-handstand',
          standard: 'You own it at a 30 second hold away from the wall.',
          dosage: dose([5, 8], [5, 30], [60, 90], [2, 3]),
          tip: 'From the wall, float one foot away at a time and balance with your fingertips. Count seconds, not attempts.'
        }
      ],
      support: ['hollow-body-hold', 'pike-push-up'],
      placement: [
        { q: 'Can you hold a box pike, feet on a chair and hips over your shoulders, for 30 seconds?', yes: 1 },
        { q: 'Can you walk your feet up a wall until your chest is close to it, and walk back down under control, 5 times?', yes: 2 },
        { q: 'Can you hold a chest-to-wall handstand for 60 seconds?', yes: 3 }
      ],
      safety: [
        'Clear the space around you and practise on a firm floor. Use a solid wall, not a door.',
        'Learn to step down and to turn out to the side before you practise away from the wall.',
        'Come down if your arms start to shake or bend. A tired handstand is how people land on their head.',
        'Aching wrists mean you have done enough for today.'
      ]
    },
    {
      id: 'muscle-up', name: 'Muscle-up',
      tagline: 'Pull from a hang to straight arms above the bar.',
      summary: 'A muscle-up takes you from hanging under a bar to holding yourself above it in one movement: a high, hard pull, a fast turn of the wrists over the bar, then a dip to locked arms. It needs pulling power more than anything else, plus a strong straight bar dip.',
      timeline: 'If you can already do 10 clean pull-ups, a first strict muscle-up usually takes 3 to 6 months. Starting from 5 pull-ups, allow 6 to 12 months.',
      equipment: ['bar'],
      prerequisites: [
        { text: '5 strict pull-ups', exerciseId: 'pull-up' },
        { text: '10 dips', exerciseId: 'dip' },
        { text: 'A solidly fixed bar with clear space above it (a doorway bar will not do)', exerciseId: null }
      ],
      howToTrain: [
        'Do muscle-up work first on a pulling day, after your warm-up, while you can still pull fast.',
        'Do 3 to 5 small sets and leave 1 to 2 reps in reserve. Every pull should be as fast and as high as the first.',
        'Rest 2 to 3 minutes between sets.',
        'Train it 2 times a week, 3 at most, with a rest day between.',
        'Keep it strict. Swinging and kipping hide the weak part and are hard on your elbows.'
      ],
      frequency: { perWeek: [2, 3], restDays: 1 },
      steps: [
        {
          exerciseId: 'pull-up',
          standard: 'Every set reaches 10 reps from a full hang with your chin clearly over the bar.',
          dosage: dose([3, 4], [6, 10], [120, 120], [1, 2]),
          tip: 'Pull fast on the way up and lower for 2 to 3 seconds. Speed is what carries you over the bar later.'
        },
        {
          exerciseId: 'chest-to-bar-pull-up',
          standard: 'Every set reaches 5 reps with the bar touching your chest.',
          dosage: dose([3, 4], [3, 5], [120, 180], [1, 2]),
          tip: 'Lean back slightly and aim the bar at the bottom of your chest, not your chin.'
        },
        {
          exerciseId: 'straight-bar-dip',
          standard: 'Every set reaches 10 reps, lowered until the bar touches your lower chest and pressed to locked arms.',
          dosage: dose([3, 4], [5, 10], [120, 120], [1, 2]),
          tip: 'Use a bar at chest height so you can jump to the top. Keep chest-to-bar pull-ups going on the same day.'
        },
        {
          exerciseId: 'muscle-up-negative',
          standard: 'Every set reaches 5 reps of about 5 seconds each, with the turn-over under control.',
          dosage: dose([3, 4], [2, 5], [120, 180], [1, 2]),
          tip: 'Jump or climb to the top, then make the middle part, where your chest passes the bar, as slow as you can.'
        },
        {
          exerciseId: 'muscle-up',
          standard: 'You own it at 3 clean reps in a row, with no swing and both elbows coming over together.',
          dosage: dose([3, 5], [1, 3], [120, 180], [1, 2]),
          tip: 'Pull the bar to your lower chest, then throw your elbows up and over. Single reps with full rest work best.'
        }
      ],
      support: ['dead-hang', 'scapular-pull-up', 'dip', 'hanging-knee-raise'],
      placement: [
        { q: 'Can you do 5 strict pull-ups from a full hang?', yes: 0 },
        { q: 'Can you do 10 strict pull-ups?', yes: 1 },
        { q: 'Can you do 5 pull-ups in which the bar touches your chest?', yes: 2 },
        { q: 'Can you do 10 straight bar dips?', yes: 3 },
        { q: 'Can you lower from the top of the bar to a full hang in 5 seconds, 5 times in a row?', yes: 4 }
      ],
      safety: [
        'Use a bar that is fixed solidly and has clear space above it. A doorway bar is not safe for this.',
        'Do not swing or kip your way over. A fast, uncontrolled turn-over is hard on your elbows and shoulders.',
        'An ache in the elbow or inner forearm that builds from session to session means halve your sets for a week.'
      ]
    },
    {
      id: 'front-lever', name: 'Front lever',
      tagline: 'Hang level under the bar, face up, body straight.',
      summary: 'In a front lever you hang from a bar with straight arms and hold your body level with the floor, face up. Your lats and the backs of your shoulders push the bar down toward your hips while your core keeps you in one line. Long legs make it much harder.',
      timeline: 'A solid tuck front lever often comes within 1 to 2 months if you can already do 8 pull-ups. A full front lever takes most people 2 to 3 years.',
      equipment: ['bar'],
      prerequisites: [
        { text: '8 strict pull-ups', exerciseId: 'pull-up' },
        { text: 'A 30 second dead hang', exerciseId: 'dead-hang' },
        { text: 'A 30 second hollow body hold', exerciseId: 'hollow-body-hold' }
      ],
      howToTrain: [
        'Do lever work early on a pulling day, before pull-ups, while your lats are fresh.',
        'Do 4 to 5 short holds and end each one 2 to 3 seconds before your hips sag or your elbows bend.',
        'Rest 90 seconds to 3 minutes between holds.',
        'Train it 2 times a week, 3 at most, with a rest day between.',
        'Keep doing pull-ups or rows after your holds. A stronger pull makes every step easier.'
      ],
      frequency: { perWeek: [2, 3], restDays: 1 },
      steps: [
        {
          exerciseId: 'tuck-front-lever',
          standard: 'Every set reaches 20 seconds with straight arms and a level back.',
          dosage: dose([4, 5], [8, 20], [90, 120], [2, 3]),
          tip: 'Think of pushing the bar down toward your hips with straight arms, as if closing a heavy lid.'
        },
        {
          exerciseId: 'advanced-tuck-front-lever',
          standard: 'Every set reaches 15 seconds with a flat back and straight arms.',
          dosage: dose([4, 5], [6, 15], [90, 120], [2, 3]),
          tip: 'Flatten your back first. Then move your knees away from your chest until they are over your hips.'
        },
        {
          exerciseId: 'one-leg-front-lever',
          standard: 'Every set reaches 10 seconds on either leg with level hips.',
          dosage: dose([4, 5], [5, 10], [120, 180], [2, 3]),
          tip: 'Swap the straight leg each set. Squeeze the glute of the straight leg to stop that hip folding.'
        },
        {
          exerciseId: 'straddle-front-lever',
          standard: 'Every set reaches 10 seconds with straight legs and level hips.',
          dosage: dose([4, 5], [4, 10], [120, 180], [2, 3]),
          tip: 'Open your legs as wide as you can at first. Bring them together slowly over the following months.'
        },
        {
          exerciseId: 'front-lever',
          standard: 'You own it at a 10 second hold with your legs together and no bend at your hips.',
          dosage: dose([4, 6], [3, 10], [120, 180], [1, 2]),
          tip: 'Film yourself from the side. Most people think they are level when their hips are still low.'
        }
      ],
      support: ['pull-up', 'scapular-pull-up', 'hollow-body-hold'],
      placement: [
        { q: 'Can you do 8 strict pull-ups?', yes: 0 },
        { q: 'Can you hold a tuck front lever, back level, for 20 seconds?', yes: 1 },
        { q: 'Can you hold an advanced tuck front lever with a flat back for 15 seconds?', yes: 2 },
        { q: 'Can you hold a one-leg front lever for 10 seconds on each leg?', yes: 3 },
        { q: 'Can you hold a straddle front lever for 10 seconds?', yes: 4 }
      ],
      safety: [
        'Check that your bar is fixed solidly before you lean back under it. A doorway bar must be seated properly every time.',
        'Straight-arm pulling loads your elbows and the tendons on the inside of your forearms. Add hold time in small steps.',
        'Sharp elbow pain, or pain still there the next day, means cut back.'
      ]
    },
    {
      id: 'back-lever', name: 'Back lever',
      tagline: 'Hang level under the bar, face down, body straight.',
      summary: 'In a back lever you hang from a bar or rings with your arms behind you and hold your body level, face down. It needs shoulders loose enough to reach behind you, and a strong chest, shoulders and biceps to hold the position with straight arms.',
      timeline: 'This is usually the first lever people get. After a few weeks spent on skin the cat, a full back lever takes most strong beginners 6 to 12 months.',
      equipment: ['bar'],
      prerequisites: [
        { text: '5 strict pull-ups', exerciseId: 'pull-up' },
        { text: 'A 30 second dead hang', exerciseId: 'dead-hang' },
        { text: '10 hanging knee raises without swinging', exerciseId: 'hanging-knee-raise' },
        { text: 'Shoulders that are pain-free when you reach behind your back', exerciseId: null }
      ],
      howToTrain: [
        'Do it early on a pulling day, after a thorough shoulder warm-up and a few easy skin the cats.',
        'Do 3 to 5 short holds and end each one 2 to 3 seconds before your hips drop or your elbows bend.',
        'Rest 90 seconds to 3 minutes between holds.',
        'Train it 2 times a week with at least 2 days between. Your biceps tendons need the time.',
        'Stay on skin the cat until it is smooth and pain-free. It builds the shoulder range that every later step needs.'
      ],
      frequency: { perWeek: [2, 2], restDays: 2 },
      steps: [
        {
          exerciseId: 'skin-the-cat',
          standard: 'Every set reaches 5 slow reps with a 2 second pause at the bottom and no shoulder pain.',
          dosage: dose([3, 3], [2, 5], [90, 120], [2, 3]),
          tip: 'Use a low bar or rings so your feet can touch the floor at the bottom while you learn the range.'
        },
        {
          exerciseId: 'tuck-back-lever',
          standard: 'Every set reaches 20 seconds with straight arms and a level back.',
          dosage: dose([3, 4], [8, 20], [90, 120], [2, 3]),
          tip: 'From the upside-down tuck, lower your hips until your back is flat like a table, then stop.'
        },
        {
          exerciseId: 'advanced-tuck-back-lever',
          standard: 'Every set reaches 15 seconds with a flat back and straight arms.',
          dosage: dose([3, 4], [6, 15], [90, 120], [2, 3]),
          tip: 'Let your knees move away from your chest until your thighs point straight down.'
        },
        {
          exerciseId: 'straddle-back-lever',
          standard: 'Every set reaches 10 seconds with straight legs and a flat back.',
          dosage: dose([3, 5], [4, 10], [120, 180], [2, 3]),
          tip: 'Squeeze your glutes and tuck your tailbone. A banana-shaped back is the usual fault here.'
        },
        {
          exerciseId: 'back-lever',
          standard: 'You own it at a 10 second hold with your legs together and your body level.',
          dosage: dose([3, 5], [3, 10], [120, 180], [2, 3]),
          tip: 'Lower into it from the upside-down hang rather than lifting into it from below.'
        }
      ],
      support: ['dead-hang', 'chin-up', 'arch-body-hold'],
      placement: [
        { q: 'Can you do 5 strict pull-ups?', yes: 0 },
        { q: 'Can you do 5 slow skin the cats with no shoulder pain?', yes: 1 },
        { q: 'Can you hold a tuck back lever for 20 seconds?', yes: 2 },
        { q: 'Can you hold an advanced tuck back lever with a flat back for 15 seconds?', yes: 3 },
        { q: 'Can you hold a straddle back lever for 10 seconds?', yes: 4 }
      ],
      safety: [
        'The back lever stretches your biceps tendon hard at the elbow. Use an ordinary overhand grip, keep sets short and never drop into the position.',
        'Skin the cat takes your shoulders to the end of their range. Lower into the bottom slowly and stop if you feel a pinch at the front of a shoulder.',
        'Use a bar or rings low enough that you can put your feet down if you need to.',
        'Sharp pain in the crease of an elbow or the front of a shoulder means stop for the day.'
      ]
    },
    {
      id: 'pistol', name: 'Pistol squat',
      tagline: 'A full squat on one leg.',
      summary: 'A pistol squat is a full-depth squat on one leg with the other leg held straight out in front. Your legs are probably strong enough already. What it adds is balance, ankle and hip mobility, and control at the very bottom.',
      timeline: 'If you already squat in the gym, expect 1 to 3 months to 5 clean reps on each leg. Stiff ankles are the usual hold-up and can add a few months.',
      equipment: ['doorframe', 'box'],
      prerequisites: [
        { text: '20 bodyweight squats to full depth with your heels down', exerciseId: null },
        { text: '8 Bulgarian split squats on each leg', exerciseId: 'bulgarian-split-squat' }
      ],
      howToTrain: [
        'Do it after your skill work, as the first leg exercise of the day.',
        'Do 3 sets on each leg and leave 1 to 2 reps in reserve. Start every set with your weaker leg.',
        'Rest 90 seconds to 2 minutes between sets.',
        'Train it 1 to 2 times a week. Your knees and hips need a couple of days between sessions.',
        'Lower for 3 seconds on every rep. Control on the way down is what you are really training.'
      ],
      frequency: { perWeek: [1, 2], restDays: 2 },
      steps: [
        {
          exerciseId: 'assisted-pistol-squat',
          standard: 'Every set reaches 10 reps on each leg with only a light fingertip hold.',
          dosage: dose([3, 3], [6, 10], [90, 90], [1, 2]),
          tip: 'Use less hand each week: a full grip, then fingertips, then one finger.'
        },
        {
          exerciseId: 'box-pistol-squat',
          standard: 'Every set reaches 8 reps on each leg to a seat at knee height or lower, with no hands.',
          dosage: dose([3, 3], [5, 8], [90, 120], [1, 2]),
          tip: 'Lower the seat a little at a time: a chair, then a low stool, then a step.'
        },
        {
          exerciseId: 'pistol-squat',
          standard: 'You own it at 5 clean reps on each leg.',
          dosage: dose([3, 4], [2, 5], [120, 120], [1, 2]),
          tip: 'Reach your arms forward as a counterweight and keep your whole foot flat on the floor.'
        }
      ],
      support: ['bulgarian-split-squat', 'single-leg-glute-bridge', 'deep-squat-hold'],
      placement: [
        { q: 'Can you do 8 Bulgarian split squats on each leg?', yes: 0 },
        { q: 'Can you do 10 one-leg squats on each leg while holding a door frame only for balance?', yes: 1 },
        { q: 'Can you sit down to a chair and stand up on one leg, 8 times on each leg, without using your hands?', yes: 2 }
      ],
      safety: [
        'A dull ache in the muscles is fine. Sharp pain at the front of the knee is not: go back a step and shorten the range.',
        'Hold a door frame, not a door, because doors swing. Use a chair that cannot slide.'
      ]
    }
  ];

  /* ------------------------------------------------------------------ wiring: prev / next / paths ---- */

  var byId = new Map();
  EXERCISES.forEach(function (e) { byId.set(e.id, e); });

  LINES.forEach(function (line) {
    line.forEach(function (id, i) {
      var e = byId.get(id);
      if (!e) return;
      e.prev = i > 0 ? line[i - 1] : null;
      e.next = i < line.length - 1 ? line[i + 1] : null;
    });
  });

  PATHS.forEach(function (p) {
    p.steps.map(function (s) { return s.exerciseId; }).concat(p.support).forEach(function (id) {
      var e = byId.get(id);
      if (e && e.paths.indexOf(p.id) === -1) e.paths.push(p.id);
    });
  });

  /* ------------------------------------------------------------------ programmes (the default plan) ---- */

  /*
   * One row of the plan as an exercise item.
   *   rest / restSec: the Rest column as written, and its midpoint in seconds (null, null for "–").
   *   more: { alt, rir, light, optional }. Without more.rir the item takes the exercise's default dosage.rir
   *   (null for a drill such as the easy walk). perSide always follows the exercise.
   */
  function row(slot, block, exerciseId, sets, range, unit, rest, restSec, note, more) {
    var ex = byId.get(exerciseId);
    more = more || {};
    return {
      slot: slot, block: block, exerciseId: exerciseId, altExerciseId: more.alt || null,
      sets: sets, range: range, unit: unit, perSide: Boolean(ex && ex.perSide), rest: rest, restSec: restSec,
      rir: more.rir || (ex && ex.kind === 'work' ? ex.dosage.rir.slice() : null),
      note: note, optional: more.optional === true, light: more.light === true
    };
  }

  /* A whole routine (warm-up, cool-down or mobility) as one item. */
  function routineRow(slot, block, routine, minutes, note) {
    return { slot: slot, block: block, routine: routine, minutes: minutes, note: note };
  }

  var HOME = {
    id: 'home', name: 'Home week',
    summary: 'A full week at home with two skill days, three strength days, one easy mobility day and one full rest day.',
    kit: 'A doorway pull-up bar if you can get one (no bar = rows under a sturdy table), two sturdy chairs for dips, a wall, and a chair or box.',
    schedule: 'weekly', perWeek: null, restDays: null,
    days: [
      {
        id: 'home-mon', dow: 1, title: 'Skill A: L-sit + getting used to upside down', type: 'skill', minutes: 50, note: null,
        items: [
          routineRow('home-mon-1', 'warmup', 'warmup', 10, 'The wrist and shoulder routine. Never skip it.'),
          row('home-mon-2', 'skill', 'support-hold', [3, 3], [20, 30], 'sec', '60s', 60,
            'Arms locked, shoulders pushed down away from your ears. The first step of the L-sit.'),
          row('home-mon-3', 'skill', 'tuck-l-sit', [5, 5], [10, 20], 'sec', '60–90s', 75,
            'Main skill of the day. Knees tucked to your chest, feet off the floor, push down hard. When 20s is easy, straighten one leg, then both.'),
          row('home-mon-4', 'skill', 'box-pike-hold', [4, 4], [20, 30], 'sec', '60s', 60,
            'Feet on a chair, hands on the floor, hips stacked over your shoulders. Gets you used to being upside down without a full handstand.'),
          row('home-mon-5', 'strength', 'elevated-pike-push-up', [3, 3], [5, 6], 'reps', '2 min', 120,
            'Stop 2–3 reps before failure. From week 9, swap for wall HSPU negatives.', { light: true, rir: [2, 3] }),
          row('home-mon-6', 'core', 'hollow-body-hold', [3, 3], [20, 30], 'sec', '45s', 45,
            'Lower back pressed into the floor.'),
          routineRow('home-mon-7', 'cooldown', 'cooldown', 5, "Wrists, chest, child's pose.")
        ]
      },
      {
        id: 'home-tue', dow: 2, title: 'Strength: pull + legs', type: 'strength', minutes: 60, note: null,
        items: [
          routineRow('home-tue-1', 'warmup', 'warmup', 10, 'Same routine. Add a few dead hangs if you have a bar.'),
          row('home-tue-2', 'strength', 'pull-up', [4, 4], [6, 10], 'reps', '2 min', 120,
            'No bar? Lie under a sturdy table, grip the edge, pull your chest up to it.', { alt: 'table-row' }),
          row('home-tue-3', 'strength', 'chin-up', [3, 3], [6, 10], 'reps', '2 min', 120,
            'Palms facing you. Full hang at the bottom, chin over the bar.', { alt: 'table-row' }),
          row('home-tue-4', 'strength', 'scapular-pull-up', [3, 3], [8, 8], 'reps', '60s', 60,
            'Arms straight, pull your shoulder blades down and back. Great for shoulder health.'),
          row('home-tue-5', 'strength', 'bulgarian-split-squat', [3, 3], [8, 12], 'reps', '90s', 90,
            'Back foot on a chair or bed. Slow on the way down.'),
          row('home-tue-6', 'strength', 'single-leg-glute-bridge', [3, 3], [12, 12], 'reps', '60s', 60,
            'Squeeze your glute hard at the top for 1 second.'),
          row('home-tue-7', 'core', 'hanging-knee-raise', [3, 3], [10, 12], 'reps', '60s', 60,
            'No swinging. Curl your hips up, not just your knees.', { alt: 'lying-leg-raise' }),
          routineRow('home-tue-8', 'cooldown', 'cooldown', 5, 'Lats, hips, hamstrings.')
        ]
      },
      {
        id: 'home-wed', dow: 3, title: 'Strength: push + core', type: 'strength', minutes: 60, note: null,
        items: [
          routineRow('home-wed-1', 'warmup', 'warmup', 10, 'Same routine, extra time on wrists.'),
          row('home-wed-2', 'strength', 'pike-push-up', [4, 4], [6, 10], 'reps', '2 min', 120,
            'Your main lift for handstand push-ups. Head lowers in FRONT of your hands. 3s down.', { alt: 'elevated-pike-push-up' }),
          row('home-wed-3', 'strength', 'dip', [3, 3], [8, 12], 'reps', '2 min', 120,
            'Lean slightly forward. Stop the depth where your shoulders still feel good.'),
          row('home-wed-4', 'strength', 'pseudo-planche-push-up', [3, 3], [6, 8], 'reps', '2 min', 120,
            'Hands by your lower ribs, keep the forward lean the whole rep.'),
          row('home-wed-5', 'strength', 'diamond-push-up', [3, 3], [10, 15], 'reps', '90s', 90,
            'Hands together under your chest. Elbows close to your body.'),
          row('home-wed-6', 'core', 'arch-body-hold', [3, 3], [20, 20], 'sec', '45s', 45,
            'Superman position. Squeeze glutes and upper back.'),
          row('home-wed-7', 'core', 'tuck-l-sit', [3, 3], [10, 10], 'sec', '60s', 60,
            'On the floor, chairs or parallettes. Arms locked, push down hard.'),
          routineRow('home-wed-8', 'cooldown', 'cooldown', 5, 'Chest, front of shoulders, wrists.')
        ]
      },
      {
        id: 'home-thu', dow: 4, title: 'Rest + mobility', type: 'mobility', minutes: 30, note: 'Keep it easy today.',
        items: [
          routineRow('home-thu-1', 'mobility', 'warmup', 10, 'The full warm-up wrist series, done slowly and gently.'),
          routineRow('home-thu-2', 'mobility', 'mobility', 12, 'Downward dog, deep squat hold, pigeon stretch, thread the needle.'),
          row('home-thu-3', 'mobility', 'easy-walk', [1, 1], [20, 30], 'min', null, null,
            'Just move. No hard training today.')
        ]
      },
      {
        id: 'home-fri', dow: 5, title: 'Skill B: planche + L-sit', type: 'skill', minutes: 50, note: null,
        items: [
          routineRow('home-fri-1', 'warmup', 'warmup', 10, 'Same routine. Extra wrist rocks before planche work.'),
          row('home-fri-2', 'skill', 'tuck-l-sit', [4, 4], [10, 20], 'sec', '60–90s', 75,
            'Shorter than in Skill A. Quality only.'),
          row('home-fri-3', 'skill', 'planche-lean', [4, 4], [10, 20], 'sec', '60–90s', 75,
            'Main skill of the day. Arms locked, lean a little further each week.'),
          row('home-fri-4', 'skill', 'frog-stand', [4, 4], [5, 15], 'sec', '90s', 90,
            'Frog stand until 20s is easy, then try tuck planche (knees off the elbows).'),
          row('home-fri-5', 'strength', 'pseudo-planche-push-up', [2, 2], [5, 6], 'reps', '2 min', 120,
            'Smooth reps, not to failure.', { light: true, rir: [2, 3] }),
          row('home-fri-6', 'core', 'hollow-body-rock', [3, 3], [15, 15], 'reps', '45s', 45,
            'Hold the hollow shape and rock gently.'),
          routineRow('home-fri-7', 'cooldown', 'cooldown', 5, 'Wrists and forearms especially.')
        ]
      },
      {
        /* The plan lists six rows for Saturday: there is no cool-down row on this day. */
        id: 'home-sat', dow: 6, title: 'Strength: full body', type: 'strength', minutes: 50, note: null,
        items: [
          routineRow('home-sat-1', 'warmup', 'warmup', 10, 'Same routine.'),
          row('home-sat-2', 'strength', 'pull-up', [3, 3], [6, 10], 'reps', '2 min', 120,
            'Try for 1 more rep than on your pull + legs day.', { alt: 'table-row' }),
          row('home-sat-3', 'strength', 'feet-elevated-push-up', [3, 3], [10, 15], 'reps', '90s', 90,
            'Feet on a chair. Body in one straight line.'),
          row('home-sat-4', 'strength', 'pike-push-up', [3, 3], [8, 10], 'reps', '2 min', 120,
            "You've already pressed this week, so keep 2 reps in the tank.", { rir: [2, 2] }),
          row('home-sat-5', 'strength', 'assisted-pistol-squat', [3, 3], [6, 10], 'reps', '90s', 90,
            'Hold a door frame for balance, or sit down to a chair on one leg.', { alt: 'box-pistol-squat' }),
          row('home-sat-6', 'core', 'hollow-body-hold', [3, 3], [30, 30], 'sec', '45s', 45,
            'Finish strong.')
        ]
      },
      {
        id: 'home-sun', dow: 0, title: 'Full rest', type: 'rest', minutes: null,
        note: 'Eat well, sleep well. A light walk is fine.',
        items: []
      }
    ]
  };

  var GYM = {
    id: 'gym', name: 'Gym week',
    summary: 'One calisthenics session, 2–3× a week with a rest day between. Pair with leg days or rest days, not the day before or after heavy bench, overhead press or rows.',
    kit: null,
    schedule: 'flex', perWeek: [2, 3], restDays: 1,
    days: [
      {
        id: 'gym-session', dow: null, title: 'Calisthenics session', type: 'skill', minutes: 65, note: null,
        items: [
          routineRow('gym-1', 'warmup', 'warmup', 10, 'The wrist and shoulder routine. Never skip it.'),
          row('gym-2', 'skill', 'tuck-l-sit', [4, 5], [10, 20], 'sec', '60–90s', 75,
            'On the floor, chairs or parallettes. Knees tucked, feet off the floor, arms locked, push down hard. When 20s is easy, straighten one leg, then both.'),
          row('gym-3', 'skill', 'planche-lean', [4, 4], [10, 20], 'sec', '60–90s', 75,
            'Push-up position, arms locked. Lean shoulders past your hands, shoulder blades pushed apart. Lean a bit further each week.'),
          row('gym-4', 'skill', 'frog-stand', [3, 3], [10, 20], 'sec', '60s', 60,
            'Knees on the backs of your elbows, tip forward until your feet lift.', { optional: true }),
          row('gym-5', 'strength', 'pike-push-up', [3, 4], [6, 10], 'reps', '2 min', 120,
            'Hips high. Head lowers in FRONT of your hands (a triangle). Elbows about 45°. 3s down, 1s up. Feet on a box once 4×10 is easy.'),
          row('gym-6', 'strength', 'pseudo-planche-push-up', [3, 3], [6, 8], 'reps', '2 min', 120,
            'Hands turned out, by your lower ribs. Keep the forward lean the whole rep. Use your knees if needed.'),
          row('gym-7', 'strength', 'pull-up', [3, 3], [6, 10], 'reps', '2 min', 120,
            'Balances all the pushing and keeps your shoulders healthy.', { alt: 'table-row' }),
          row('gym-8', 'core', 'hollow-body-hold', [3, 3], [20, 30], 'sec', '45s', 45,
            'Lower back pressed into the floor.'),
          row('gym-9', 'core', 'arch-body-hold', [3, 3], [20, 20], 'sec', '45s', 45,
            'Squeeze your glutes and upper back.'),
          row('gym-10', 'core', 'box-pike-hold', [3, 3], [20, 30], 'sec', '60s', 60,
            'Feet on a chair, hands on the floor, hips over your shoulders. Gentle practice for being upside down.', { optional: true }),
          routineRow('gym-11', 'cooldown', 'cooldown', 5, "Wrist stretches, doorway chest stretch, child's pose.")
        ]
      }
    ]
  };

  var PROGRAMMES = [HOME, GYM];

  /* ------------------------------------------------------------------ routines ---- */
  /* warmup and cooldown are the Warm-up and Cool-down rows of the source plan, in order and verbatim. */

  var ROUTINES = {
    warmup: {
      id: 'warmup', name: 'Warm-up', minutes: 10,
      items: [
        { exerciseId: 'wrist-circles', dose: '20 each way', sets: 1, note: 'Slow, full circles.' },
        { exerciseId: 'wrist-rocks', dose: '10 each position', sets: 1, note: 'Fingers forward, then sideways, then pointing back at your knees.' },
        { exerciseId: 'palm-lifts', dose: '10', sets: 1, note: 'Hands flat, lift your palms and keep your fingers on the floor.' },
        { exerciseId: 'arm-circles', dose: '15 each', sets: 1, note: 'Loosen up the shoulders.' },
        { exerciseId: 'scapular-push-up', dose: '10', sets: 2, note: 'Arms stay straight. Only your shoulder blades move together and apart.' },
        { exerciseId: 'downward-dog', dose: '30s', sets: 1, note: 'Push your chest toward your feet.' },
        { exerciseId: 'hollow-body-hold', dose: '20s', sets: 1, note: 'Just to switch your core on.' }
      ]
    },
    cooldown: {
      id: 'cooldown', name: 'Cool-down stretch', minutes: 5,
      items: [
        { exerciseId: 'wrist-stretch', dose: '30s each', sets: 1, note: 'Palms down and palms up, both directions.' },
        { exerciseId: 'doorway-chest-stretch', dose: '30s', sets: 1, note: 'Forearm on the door frame, step through.' },
        { exerciseId: 'childs-pose', dose: '30s', sets: 1, note: 'Arms reaching forward.' }
      ]
    },
    mobility: {
      id: 'mobility', name: 'Shoulder + hip mobility', minutes: 12,
      items: [
        { exerciseId: 'downward-dog', dose: '2 min', sets: 1, note: 'In holds of about 30 seconds, bending one knee and then the other in between.' },
        { exerciseId: 'deep-squat-hold', dose: '2–3 min', sets: 1, note: 'Heels down, chest up. Stand up for a break whenever you need one.' },
        { exerciseId: 'pigeon-stretch', dose: '90s each side', sets: 1, note: 'Hips square. You should feel the outside of your front hip, not your knee.' },
        { exerciseId: 'thread-the-needle', dose: '10 each side', sets: 1, note: 'Slow reps, with a breath at each end.' }
      ]
    }
  };

  /* ------------------------------------------------------------------ glossary ---- */

  var GLOSSARY = [
    { term: 'RIR (reps in reserve)', text: 'How many more good reps you could have done when you stopped the set, so RIR 2 means you stopped 2 reps before failure. For holds, count it as how many more 2 to 3 second chunks you could have held with good form.' },
    { term: 'Set', text: 'One round of an exercise done without stopping, such as 8 push-ups or one 20 second hold. You rest between sets.' },
    { term: 'Rep', text: 'One complete movement of an exercise, down and up. It is short for repetition.' },
    { term: 'Hold', text: 'An exercise where you stay still in one position and count seconds instead of reps.' },
    { term: 'Tempo', text: 'How fast you move through a rep. "3s down, 1s up" means lower for 3 seconds and come up in 1.' },
    { term: 'Hollow body', text: 'The basic body shape of calisthenics: lower back flat, ribs pulled down, glutes squeezed and legs together. You use it in handstands, levers and planches.' },
    { term: 'Arch body', text: 'The opposite of the hollow body: face down with your chest and legs lifted, like a superman. It strengthens the back of your body.' },
    { term: 'Shoulder blades (scapula)', text: 'The two flat bones on your upper back that your arms hang from. Many calisthenics cues are really about where you put them.' },
    { term: 'Protraction', text: 'Shoulder blades spread apart, so your upper back rounds as you push the floor away. You use it in planche leans and at the top of a push-up.' },
    { term: 'Depression (shoulders pushed down)', text: 'Shoulder blades pulled down, so your shoulders move away from your ears. You use it in support holds, L-sits and dips.' },
    { term: 'Retraction', text: 'Shoulder blades squeezed together toward your spine. You use it at the top of a row.' },
    { term: 'Pike', text: 'Folded at the hips with straight legs, like an upside-down V.' },
    { term: 'Tuck', text: 'Knees pulled up to your chest. It shortens your body, which makes a hold much easier.' },
    { term: 'Straddle', text: 'Legs straight and spread wide apart. It is the step between a tuck and a fully straight body.' },
    { term: 'Negative', text: 'Only the lowering half of a movement, done slowly. You are stronger on the way down, so negatives let you train a move you cannot yet press or pull up.' },
    { term: 'Lockout', text: 'Arms or legs completely straight. Keeping your elbows locked is what makes a straight-arm skill count.' },
    { term: 'False grip', text: 'A grip with your wrist bent over the top of the bar or ring, so the heel of your hand rests on it. It shortens the turn-over in a muscle-up.' },
    { term: 'Kipping', text: 'Swinging your body to throw yourself through a rep. You avoid it here because strict reps build the strength the skills need and are kinder to your shoulders and elbows.' },
    { term: 'Deload', text: 'An easier week with about half your usual sets, taken every 4 to 6 weeks or whenever your joints feel beaten up. It gives your joints and tendons time to catch up.' },
    { term: 'Parallettes', text: 'Two small, low handles you hold for L-sits, planche work and push-ups. They keep your wrists straighter and give your feet more room than the floor.' },
    { term: 'Lever', text: 'A hold with your body level with the floor while you hang from straight arms, face up (front lever) or face down (back lever).' },
    { term: 'Kick-up', text: 'Swinging one leg up, then the other, to get into a handstand against a wall.' },
    { term: 'Turn-over', text: 'The moment in a muscle-up when your chest passes over the bar and your elbows swing from below it to above it.' }
  ];

  /* ------------------------------------------------------------------ the plan's three rules (verbatim) ---- */

  var RULES = {
    goldenRule: 'Stop a set when your form breaks. Sharp wrist or elbow pain, or pain still there the next day = cut back.',
    moveUpWhen: 'Every set hits the top of the range with good form → go to the next variation (see the Progress tab).',
    howOften: '2–3× a week with a rest day between. Pair with leg days or rest days, not the day before or after heavy bench, overhead press or rows.'
  };

  /* ------------------------------------------------------------------ lookups ---- */

  function index(list) {
    var map = new Map();
    list.forEach(function (x) { map.set(x.id, x); });
    return map;
  }
  var pathById = index(PATHS);
  var programmeById = index(PROGRAMMES);
  var routineById = index([ROUTINES.warmup, ROUTINES.cooldown, ROUTINES.mobility]);

  /* The whole prev/next line containing the exercise, easiest first. [] for an unknown id. */
  function chain(exerciseId) {
    var e = byId.get(exerciseId);
    if (!e) return [];
    var seen = new Set([e.id]);
    while (e.prev !== null && byId.has(e.prev) && !seen.has(e.prev)) {
      e = byId.get(e.prev);
      seen.add(e.id);
    }
    var line = [];
    while (e && line.indexOf(e.id) === -1) {
      line.push(e.id);
      e = e.next === null ? undefined : byId.get(e.next);
    }
    return line;
  }

  root.CaliLib = {
    VERSION: 1,
    CATEGORIES: CATEGORIES,
    EXERCISES: EXERCISES,
    PATHS: PATHS,
    PROGRAMMES: PROGRAMMES,
    ROUTINES: ROUTINES,
    GLOSSARY: GLOSSARY,
    RULES: RULES,
    exercise: function (id) { return byId.get(id); },
    path: function (id) { return pathById.get(id); },
    programme: function (id) { return programmeById.get(id); },
    routine: function (id) { return routineById.get(id); },
    chain: chain
  };
})(typeof window !== 'undefined' ? window : globalThis);
