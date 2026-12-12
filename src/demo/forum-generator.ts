// Deterministic generator for a realistic semester's worth of fictional Ed Discussion threads
// across the demo's four Ed-enabled units (FIT2004, FIT2086, FIT3171, MAT1830).
//
// Everything here is invented: student names come from a generated pool, staff come only from
// DEMO_STAFF slots ("admin" | "tutor" | "tutor2"), and every title, question and reply is
// assembled from generic syllabus topics and templates with a fixed PRNG seed.

import { ASSESSMENTS, DEMO_STAFF, THREADS as CORE_THREADS, UNITS, type Assessment, type By, type DemoPost, type Thread } from "./semester";
import { MORE_THREADS } from "./semester-forum";

const GENERATOR_SEED = 0x5f3759df;
export const GENERATED_THREAD_ID_START = 10001;

// 25 first names x 20 last names = 500 fictional student names, disjoint from DEMO_STAFF.
const STUDENT_FIRST_NAMES = [
  "Aiden",
  "Amara",
  "Caleb",
  "Chloe",
  "Daniel",
  "Elena",
  "Ethan",
  "Farah",
  "Grace",
  "Hana",
  "Isaac",
  "Jasmine",
  "Kai",
  "Liam",
  "Maya",
  "Nikhil",
  "Olivia",
  "Oscar",
  "Rohan",
  "Samira",
  "Sofia",
  "Tessa",
  "Victor",
  "Yuki",
  "Zoe",
] as const;

const STUDENT_LAST_NAMES = [
  "Alvarez",
  "Bhatia",
  "Brooks",
  "Cho",
  "Costa",
  "Das",
  "Foster",
  "Grant",
  "Hosseini",
  "Ibrahim",
  "Jensen",
  "Kim",
  "Lim",
  "Martin",
  "Nguyen",
  "Patel",
  "Silva",
  "Tan",
  "Walker",
  "Zhou",
] as const;

const STAFF_NAME_SET = new Set(
  DEMO_STAFF.flatMap((staff) => [staff.admin, staff.tutor, staff.tutor2]),
);

export const STUDENT_NAME_POOL: readonly string[] = STUDENT_FIRST_NAMES.flatMap((first) =>
  STUDENT_LAST_NAMES.map((last) => `${first} ${last}`),
).filter((name) => !STAFF_NAME_SET.has(name));

export const STUDENT_NAME_SET: ReadonlySet<string> = new Set(STUDENT_NAME_POOL);

export const STAFF_SLOTS = ["admin", "tutor", "tutor2"] as const;
type StaffSlot = (typeof STAFF_SLOTS)[number];

type Rng = () => number;

function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick<T>(rng: Rng, list: readonly T[]): T {
  return list[Math.floor(rng() * list.length)]!;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

// --- Per-unit syllabus & assessment configuration -----------------------------------------------

interface TopicEntry {
  name: string;
  short: string;
  week: number; // teaching week 1..10 (used to avoid asking about week 10 topics in week 1)
  detail: string;
  pitfall: string;
  guidance: string;
  codeOrFormula?: string;
}

interface AssessmentLink {
  category: string;
  subcategory: string;
  assessment: Assessment;
  major: boolean;
  tasks: readonly string[];
  focus: readonly string[];
}

interface UnitSpec {
  unit: number;
  targetGenerated: number;
  classCategory: string; // Applied sessions | Studios | Workshops | Tutorials
  extraClassCategory?: string; // e.g. Tutorials for FIT2086
  hasSoftwareHelp: boolean;
  softwareTools: readonly string[];
  examLabel: string;
  examCategory: string;
  locations: readonly string[];
  topics: readonly TopicEntry[];
  assessmentTasks: Record<string, { tasks: readonly string[]; focus: readonly string[] }>;
}

const FIT2004_TOPICS: readonly TopicEntry[] = [
  { name: "Big-O and Big-Theta bounds", short: "asymptotic bounds", week: 1, detail: "proving tight bounds with constants c and n0", pitfall: "dropping lower-order terms without checking the domain", guidance: "Pick explicit constants c1, c2 and n0, then verify the inequality holds for every n >= n0.", codeOrFormula: "T(n) = 3n^2 + 5n log n" },
  { name: "Loop invariant proofs", short: "loop invariants", week: 1, detail: "stating initialisation, maintenance and termination cleanly", pitfall: "restating the code instead of a property of the state before each iteration", guidance: "Write the invariant as a predicate over the loop counter before the loop body executes, then check base, step and exit." },
  { name: "Master Theorem cases", short: "Master Theorem", week: 2, detail: "comparing f(n) against n^(log_b a) and checking the regularity condition", pitfall: "applying case 2 when f(n) differs by a polynomial rather than a log factor", guidance: "Compute n^(log_b a) first, then check whether f(n) is polynomially smaller, within a log^k factor, or polynomially larger.", codeOrFormula: "T(n) = 2T(n/2) + n log n" },
  { name: "Recurrence tree analysis", short: "recurrence trees", week: 2, detail: "summing work per level when subproblem sizes are uneven", pitfall: "forgetting that leaves occur at different depths for unbalanced splits", guidance: "Bound the shortest and longest root-to-leaf paths separately to get lower and upper bounds.", codeOrFormula: "T(n) = T(n/3) + T(2n/3) + cn" },
  { name: "Insertion sort worst and best cases", short: "insertion sort", week: 1, detail: "counting comparisons and shifts on nearly sorted arrays", pitfall: "confusing O(n) best case with the Θ(n^2) average case", guidance: "Insertion sort runs in Θ(n) only when inversions are O(n); random permutations still have Θ(n^2) inversions." },
  { name: "Merge sort auxiliary space", short: "merge sort space", week: 2, detail: "why merging requires O(n) extra array space on top of O(log n) stack frames", pitfall: "allocating fresh slices inside every recursive call without realising total space stays O(n)", guidance: "Reuse one scratch array of size n across merges so both auxiliary space and peak allocation stay O(n)." },
  { name: "Quicksort partitioning schemes", short: "quicksort partition", week: 2, detail: "Hoare vs Lomuto partition and handling duplicate keys", pitfall: "quadratic blow-up when all keys are equal under naive two-way partitioning", guidance: "Use three-way Dutch National Flag partitioning so all keys equal to the pivot are grouped in one linear pass." },
  { name: "Dutch National Flag algorithm", short: "Dutch National Flag", week: 2, detail: "maintaining the three boundary pointers low, mid and high in one pass", pitfall: "incrementing mid after swapping with high before inspecting the swapped element", guidance: "Only advance mid when the element is <= pivot; after swapping with high, re-check the new element at mid." },
  { name: "Quickselect expected linear time", short: "Quickselect", week: 3, detail: "finding the k-th smallest element without sorting the full array", pitfall: "assuming worst-case O(n) without median-of-medians pivot selection", guidance: "Randomised pivot selection gives O(n) expected time; deterministic O(n) worst case requires median-of-medians." },
  { name: "Median-of-medians pivot selection", short: "median-of-medians", week: 3, detail: "why groups of 5 give a 30%–70% split and the T(n/5) + T(7n/10) recurrence", pitfall: "using groups of 3, which gives T(n/3) + T(2n/3) = Θ(n log n)", guidance: "Check the fraction sum: 1/5 + 7/10 = 9/10 < 1, which makes the geometric series converge to O(n)." },
  { name: "Comparison sort lower bound", short: "sorting lower bound", week: 3, detail: "decision tree height log2(n!) = Ω(n log n)", pitfall: "thinking the lower bound applies to counting sort or radix sort", guidance: "The Ω(n log n) bound holds only for algorithms that learn order strictly through pairwise comparisons." },
  { name: "Counting sort stability", short: "counting sort", week: 3, detail: "preserving relative order of equal keys in O(n + U) time", pitfall: "using counting sort when the key universe U is much larger than n", guidance: "Store starting offsets (exclusive prefix sums) and walk left to right, or inclusive prefix sums and walk right to left." },
  { name: "Radix sort base selection", short: "radix sort", week: 4, detail: "choosing base b = n to sort integers up to n^k in O(kn) time", pitfall: "forgetting that variable-length strings require grouping by length before LSD passes", guidance: "Each pass costs O(n + b) and there are log_b(M) passes, so setting b = n balances both terms." },
  { name: "Binary heap build-heap analysis", short: "build-heap O(n)", week: 4, detail: "why bottom-up heapify takes O(n) while n insertions take O(n log n)", pitfall: "summing height h across all nodes without weighting by n / 2^(h+1)", guidance: "Most nodes sit near the leaves and sift down only 0 or 1 steps; the weighted sum converges to <= 2n." },
  { name: "Graph representations", short: "adjacency list vs matrix", week: 4, detail: "space O(V + E) vs O(V^2) and edge-lookup trade-offs", pitfall: "building an adjacency matrix when V = 10^5 and E = 2*10^5", guidance: "Use adjacency lists for sparse graphs so iterating neighbours takes O(deg(v)) instead of O(V)." },
  { name: "Breadth-first search shortest hops", short: "BFS shortest paths", week: 4, detail: "why the first discovery in an unweighted graph gives minimum edge count", pitfall: "marking vertices visited on pop instead of push, causing duplicate queue entries", guidance: "Mark each vertex discovered as soon as you enqueue it, and record its parent pointer right there." },
  { name: "Depth-first search edge classification", short: "DFS edge types", week: 5, detail: "tree, back, forward and cross edges via discovery and finish times", pitfall: "treating cross edges in a directed graph as cycles", guidance: "A cycle exists in a directed graph if and only if DFS encounters a back edge to an active (grey) ancestor." },
  { name: "Topological sort on DAGs", short: "topological sort", week: 5, detail: "Kahn's in-degree queue vs reverse DFS post-order", pitfall: "forgetting to check whether all V vertices were emitted when cycles might exist", guidance: "If Kahn's queue empties before V vertices are output, the remaining subgraph contains a directed cycle." },
  { name: "Strongly connected components", short: "Kosaraju / Tarjan SCC", week: 5, detail: "why running the second DFS in decreasing finish-time order on G^T isolates sinks", pitfall: "running the second pass on the original graph instead of the transpose", guidance: "The highest finish time in G belongs to a source SCC, which becomes a sink SCC in G^T so DFS stays trapped inside it." },
  { name: "Dijkstra's algorithm and priority queues", short: "Dijkstra's algorithm", week: 6, detail: "lazy deletion with Python heapq vs decrease-key complexity", pitfall: "assuming Dijkstra still works if only one edge has a negative weight", guidance: "With lazy deletion, skip popped entries whose distance exceeds dist[u]; total time remains O((V + E) log V)." },
  { name: "Bellman-Ford relaxation rounds", short: "Bellman-Ford", week: 6, detail: "why |V| - 1 passes suffice and how the |V|-th pass detects reachable negative cycles", pitfall: "stopping early on an incorrect order or missing disconnected negative cycles", guidance: "After k full passes, every shortest path of at most k edges is finalised; an extra improvement on pass |V| signals a negative cycle." },
  { name: "Floyd-Warshall all-pairs shortest paths", short: "Floyd-Warshall", week: 6, detail: "loop ordering k-i-j and reconstructing intermediate vertices", pitfall: "putting the intermediate vertex k as the innermost loop instead of the outermost", guidance: "The outer loop over k expands the allowed intermediate set {1..k}; moving k inward breaks the DP dependency." },
  { name: "Prim's vs Kruskal's MST", short: "Prim vs Kruskal", week: 6, detail: "cut property, cycle property and dense vs sparse complexity", pitfall: "forgetting that both algorithms require undirected connected graphs for a single spanning tree", guidance: "Prim with a matrix is O(V^2) on dense graphs; Kruskal is O(E log V) and shines on sparse graphs or pre-sorted edges." },
  { name: "Union-Find path compression", short: "Union-Find", week: 6, detail: "combining union by rank with path compression for O(alpha(n)) amortised time", pitfall: "recomputing exact tree height instead of keeping rank as an upper bound", guidance: "Keep rank unchanged during path compression; it remains a valid upper bound and preserves the inverse Ackermann guarantee." },
  { name: "0/1 knapsack recurrence and space", short: "0/1 knapsack DP", week: 7, detail: "iterating capacity backwards when compressing the DP table to 1D", pitfall: "iterating capacity forwards in 1D, which accidentally solves unbounded knapsack", guidance: "Walk capacity from W down to w_i so each state reads the previous row rather than reusing the current item.", codeOrFormula: "dp[c] = max(dp[c], dp[c - w_i] + v_i)" },
  { name: "Top-down memoisation vs bottom-up DP", short: "memoisation vs tabulation", week: 7, detail: "recursion depth limits and cache overhead in Python", pitfall: "hitting Python's 1000-frame recursion limit on long chains", guidance: "Use bottom-up iteration whenever the state order is straightforward; it avoids recursion overhead and allows rolling rows." },
  { name: "Backtracking optimal DP solutions", short: "DP backtracking", week: 7, detail: "reconstructing the chosen subset without storing full lists inside every table cell", pitfall: "storing full solution paths in each DP cell, inflating space by a factor of O(n)", guidance: "Keep only numeric costs (or a single parent choice) in the table, then walk backwards from the optimal final state." },
  { name: "Longest increasing subsequence", short: "LIS in O(n log n)", week: 7, detail: "maintaining the tails array and binary searching with bisect", pitfall: "thinking the tails array itself is the actual subsequence", guidance: "Store predecessor indices alongside tails so you can reconstruct a valid subsequence in O(n) at the end." },
  { name: "Edit distance and sequence alignment", short: "edit distance DP", week: 8, detail: "insert, delete and substitute transitions and base cases for empty prefixes", pitfall: "initialising row 0 and column 0 to all zeros instead of 0..m and 0..n", guidance: "Transforming a prefix of length i to empty takes i deletions; check base cases before debugging the inner recurrence." },
  { name: "Coin change combinations vs permutations", short: "coin change DP", week: 8, detail: "loop order (coins outer vs amount outer) and unbounded vs bounded counts", pitfall: "putting amount on the outer loop when counting unordered combinations", guidance: "Iterate coins in the outer loop to count combinations; iterate amount in the outer loop to count ordered sequences." },
  { name: "Ford-Fulkerson and residual graphs", short: "Ford-Fulkerson", week: 9, detail: "updating forward and reverse residual capacities along augmenting paths", pitfall: "forgetting to create reverse edges with initial capacity 0", guidance: "Every flow push of delta along u -> v reduces residual(u, v) by delta and increases residual(v, u) by delta." },
  { name: "Edmonds-Karp shortest augmenting path", short: "Edmonds-Karp", week: 9, detail: "why BFS guarantees O(VE^2) time independent of edge capacities", pitfall: "using DFS on large integer capacities where Ford-Fulkerson can bounce between two paths", guidance: "BFS picks minimum-hop augmenting paths, so shortest residual distances never decrease and at most O(VE) augmentations occur." },
  { name: "Max-flow min-cut reductions", short: "max-flow min-cut", week: 9, detail: "finding the min cut from vertices reachable from s in the final residual graph", pitfall: "including edges entering S from T in the cut capacity", guidance: "The cut capacity sums original capacities of edges directed from reachable set S to unreachable set T only." },
  { name: "Bipartite matching via network flow", short: "bipartite matching", week: 9, detail: "adding super-source, super-sink and unit capacities for maximum cardinality matching", pitfall: "giving middle edges capacity > 1 or allowing multiple matches per vertex", guidance: "Set source-to-left and right-to-sink capacities to 1 (or the vertex quota) so integrality yields a valid matching." },
  { name: "Circulation with lower bounds", short: "flow with lower bounds", week: 10, detail: "converting edge lower bounds l(e) into vertex supply/demand offsets", pitfall: "forgetting to add back the lower bound l(e) when reporting the final edge flow", guidance: "Reduce each edge capacity to u(e) - l(e), route excess supply/demand via a super-source/sink, and verify saturation." },
  { name: "Tries and prefix search", short: "prefix tries", week: 10, detail: "O(L) insertion and lookup independent of dictionary size", pitfall: "storing full strings at every node instead of single characters or terminal markers", guidance: "Use a fixed-size child array for small alphabets (like lowercase a-z) and mark end-of-word explicitly." },
  { name: "Suffix tries and substring queries", short: "suffix tries", week: 10, detail: "building compressed suffix trees in O(n) vs naive O(n^2) suffix tries", pitfall: "forgetting the unique terminal sentinel '$' when counting distinct suffixes", guidance: "Appending '$' guarantees no suffix is a prefix of another, so every suffix terminates at a distinct leaf." },
  { name: "AVL tree rotations and balance factors", short: "AVL rotations", week: 8, detail: "single LL/RR vs double LR/RL rotations after insertion and deletion", pitfall: "stopping after the first rotation during deletion instead of rebalancing up to the root", guidance: "Insertion needs at most one single or double rotation, whereas deletion can trigger O(log n) rotations up the path." },
  { name: "Hash tables and collision resolution", short: "hashing", week: 8, detail: "load factor alpha, linear probing clustering vs separate chaining", pitfall: "deleting in open addressing by setting a slot directly to empty instead of a tombstone", guidance: "Use lazy-deletion markers (or backward shift) in open addressing so probe sequences for later keys stay intact." },
  { name: "Amortised analysis via potential method", short: "amortised analysis", week: 5, detail: "dynamic array doubling and binary counter increments using a non-negative potential", pitfall: "choosing a potential function that drops below Phi(D_0)", guidance: "Ensure Phi(D_i) >= Phi(D_0) for every state so the sum of amortised costs upper-bounds total actual cost." },
];

const FIT2086_TOPICS: readonly TopicEntry[] = [
  { name: "Law of total probability and Bayes' theorem", short: "Bayes' theorem", week: 1, detail: "inverting conditional probabilities with partition events", pitfall: "confusing P(A | B) with P(B | A) in diagnostic test questions", guidance: "Write down the prior probabilities and likelihoods first, then compute the denominator by summing over every partition case.", codeOrFormula: "P(A|B) = P(B|A)P(A) / P(B)" },
  { name: "Expectation and variance of linear combinations", short: "linear combinations of RVs", week: 1, detail: "scaling variance by a^2 and including 2ab Cov(X, Y) when variables are dependent", pitfall: "forgetting to square the constant coefficient inside Var(aX + b)", guidance: "Check independence before dropping the covariance term; Var(aX + bY) = a^2 Var(X) + b^2 Var(Y) + 2ab Cov(X, Y)." },
  { name: "Binomial and Poisson approximations", short: "Binomial & Poisson", week: 2, detail: "when Poisson(np) approximates Binomial(n, p) well", pitfall: "using dpois vs ppois backwards when computing P(X >= k)", guidance: "Remember P(X >= k) = 1 - ppois(k - 1, lambda), not 1 - ppois(k, lambda), because the distribution is discrete." },
  { name: "Normal quantiles and standardising", short: "Normal distribution", week: 2, detail: "using pnorm and qnorm in R and checking tail direction", pitfall: "passing variance instead of standard deviation as the sd argument in pnorm()", guidance: "In R, dnorm/pnorm/qnorm always take standard deviation (sqrt(variance)), never variance." },
  { name: "Exponential memoryless property", short: "Exponential distribution", week: 2, detail: "parameterising by rate lambda = 1/mean in dexp and pexp", pitfall: "passing the mean instead of the rate lambda to rexp() or pexp()", guidance: "Check the help page ?pexp: the parameter is rate = 1 / expected waiting time." },
  { name: "Central Limit Theorem for sample means", short: "Central Limit Theorem", week: 3, detail: "approximating X-bar with N(mu, sigma^2 / n) for moderate and large n", pitfall: "forgetting the sqrt(n) divisor in the standard error of the sample mean", guidance: "The population standard deviation is sigma, whereas the sampling distribution of X-bar has standard deviation sigma / sqrt(n)." },
  { name: "Maximum likelihood estimation", short: "MLE derivation", week: 3, detail: "writing the log-likelihood, differentiating and checking the second derivative", pitfall: "forgetting to multiply the density across all n observations before taking logs", guidance: "Take logs before differentiating so products turn into sums, and verify the stationary point is a maximum.", codeOrFormula: "l(theta) = sum log f(x_i; theta)" },
  { name: "Bias, variance and MSE of estimators", short: "bias-variance MSE", week: 4, detail: "decomposing MSE(theta-hat) = Var(theta-hat) + Bias(theta-hat)^2", pitfall: "treating the MLE of sigma^2 (dividing by n) as unbiased", guidance: "The MLE divides by n and has bias -sigma^2 / n, whereas s^2 divides by n - 1 to be unbiased." },
  { name: "Confidence intervals with unknown variance", short: "t confidence intervals", week: 4, detail: "using qt(0.975, df = n - 1) instead of 1.96 for small samples", pitfall: "misinterpreting a 95% CI as a 95% probability that mu is inside one fixed interval", guidance: "State the frequentist meaning: 95% of intervals constructed this way from repeated samples cover the true parameter." },
  { name: "Approximate CIs for proportions", short: "proportion CIs", week: 4, detail: "Wald interval p-hat +/- z * sqrt(p-hat(1 - p-hat)/n) and sample size planning", pitfall: "using p-hat = 0.5 only when no pilot estimate is available vs substituting observed p-hat", guidance: "For conservative sample-size calculations with no prior estimate, p = 0.5 maximises p(1 - p) = 0.25." },
  { name: "Hypothesis testing and p-values", short: "p-values & hypotheses", week: 5, detail: "framing one-sided vs two-sided alternatives before inspecting the data", pitfall: "saying 'we accept H0' instead of 'we fail to reject H0'", guidance: "Report the test statistic, degrees of freedom, exact p-value and a plain-language conclusion in context." },
  { name: "Type I error, Type II error and power", short: "errors & power", week: 5, detail: "how sample size n and significance level alpha affect statistical power", pitfall: "thinking p-value equals P(H0 is true | data)", guidance: "The p-value is P(data at least this extreme | H0 is true); lowering alpha reduces Type I error but raises Type II error." },
  { name: "Two-sample and paired t-tests", short: "two-sample vs paired t-test", week: 5, detail: "choosing Welch's t-test vs paired differences t.test(..., paired = TRUE)", pitfall: "running an unpaired two-sample test on before-and-after measurements of the same subjects", guidance: "When measurements are linked by subject, take pairwise differences first so within-subject variation cancels out." },
  { name: "Chi-squared test of independence", short: "chi-squared tests", week: 6, detail: "expected cell counts (row * col / total) and degrees of freedom (r - 1)(c - 1)", pitfall: "applying chi-squared when expected cell counts are below 5", guidance: "Check chisq.test(tab)$expected first; if small cells appear, merge categories or use Fisher's exact test." },
  { name: "Bonferroni correction for multiple testing", short: "Bonferroni correction", week: 6, detail: "adjusting alpha to alpha / m or multiplying p-values by m", pitfall: "forgetting that running 20 tests at alpha = 0.05 gives a ~64% family-wise false positive rate", guidance: "Multiply each raw p-value by the number of simultaneous tests m (capped at 1) or compare against alpha / m." },
  { name: "Simple linear regression assumptions", short: "OLS assumptions", week: 6, detail: "linearity, independence, homoscedasticity and normality of residuals", pitfall: "checking normality on raw y instead of the fitted residuals", guidance: "Inspect Residuals vs Fitted for curvature/fan shape and the Normal Q-Q plot for tail departures." },
  { name: "Interpreting multiple regression coefficients", short: "multiple OLS", week: 7, detail: "holding all other predictors fixed when reading partial slopes", pitfall: "interpreting a partial slope as a marginal effect when predictors are correlated", guidance: "Always add 'holding all other predictors in the model constant' and quote the response units." },
  { name: "Collinearity and NA coefficients in lm()", short: "collinearity in lm()", week: 7, detail: "exact linear dependencies, dummy variable traps and inflated standard errors", pitfall: "including all k dummy indicators plus an intercept", guidance: "Let R's factor() handle dummy coding automatically, and remove redundant sum/difference columns." },
  { name: "Interaction terms and categorical predictors", short: "interaction terms", week: 7, detail: "using x1 * x2 vs x1:x2 in R formulas and reading baseline levels", pitfall: "dropping main effects while keeping an interaction term", guidance: "Follow hierarchy: when an interaction is kept, retain both constituent main effects in the model." },
  { name: "R-squared vs adjusted R-squared", short: "R^2 vs adj R^2", week: 7, detail: "why raw R^2 always increases when adding predictors", pitfall: "comparing R^2 between a linear model on y and one on log(y)", guidance: "Never compare R^2 or AIC across different transformations of the response without adjusting for the Jacobian." },
  { name: "Residual diagnostics and Cook's distance", short: "regression diagnostics", week: 8, detail: "distinguishing high-leverage points from influential outliers", pitfall: "deleting high-residual observations without checking whether they are data errors", guidance: "Fit the model with and without influential points (Cook's D > 4/n) and discuss sensitivity rather than silently dropping rows." },
  { name: "Log transformations in regression", short: "log transforms", week: 8, detail: "interpreting multiplicative effects exp(beta) on the original scale", pitfall: "forgetting that back-transforming E[log Y] gives the geometric mean, not arithmetic mean", guidance: "A one-unit rise in x multiplies the median response by exp(beta_1); report both the log-scale slope and exp(beta_1)." },
  { name: "Logistic regression and odds ratios", short: "logistic regression", week: 8, detail: "fitting glm(..., family = binomial) and converting log-odds to probabilities", pitfall: "forgetting type = 'response' inside predict(fit, newdata, type = 'response')", guidance: "Without type = 'response', predict.glm returns the linear predictor (log-odds) rather than probabilities.", codeOrFormula: "predict(fit, newdata, type = 'response')" },
  { name: "Deviance, confusion matrices and ROC curves", short: "classification metrics", week: 8, detail: "sensitivity, specificity, decision thresholds and AUC", pitfall: "relying solely on accuracy under heavy class imbalance", guidance: "Evaluate sensitivity and specificity at the chosen threshold and check how the ROC curve trades them off." },
  { name: "AIC, BIC and KIC model selection", short: "AIC vs BIC", week: 9, detail: "comparing penalty terms 2k vs k log(n) and stepwise selection with step()", pitfall: "comparing AIC values fit on different numbers of rows due to missing values", guidance: "Drop NAs on the same candidate columns first so every model is evaluated on the exact same n observations." },
  { name: "Stepwise selection directions in R", short: "step() in R", week: 9, detail: "forward, backward and both-direction AIC/BIC selection using k = log(n)", pitfall: "forgetting to pass k = log(nrow(df)) when doing BIC selection with step()", guidance: "step() defaults to k = 2 (AIC); pass k = log(n) explicitly for BIC.", codeOrFormula: "step(full_fit, direction = 'both', k = log(nrow(df)))" },
  { name: "Bias-variance trade-off", short: "bias-variance trade-off", week: 9, detail: "underfitting vs overfitting as model flexibility grows", pitfall: "measuring generalisation error on the training set instead of held-out data", guidance: "Training MSE drops monotonically with complexity, whereas test MSE forms a U-shape as variance overtakes bias reduction." },
  { name: "Cross-validation and k-fold splits", short: "k-fold CV", week: 9, detail: "comparing 5-fold, 10-fold and LOOCV error estimates", pitfall: "doing feature selection or scaling before splitting into folds (data leakage)", guidance: "Perform every preprocessing and selection step inside each training fold to keep the CV estimate honest." },
  { name: "Ridge regression and LASSO shrinkage", short: "Ridge vs LASSO", week: 9, detail: "L2 vs L1 penalties, standardisation and sparse feature selection", pitfall: "forgetting to standardise predictors before penalising coefficient magnitudes", guidance: "LASSO's L1 diamond corners set weak coefficients to exact zero; Ridge shrinks correlated predictors together." },
  { name: "Non-parametric bootstrap intervals", short: "bootstrap CIs", week: 10, detail: "resampling rows with replacement, percentile CIs and setting set.seed()", pitfall: "using too few resamples (e.g. R = 100) or sampling without replacement", guidance: "Use at least R = 1000–5000 resamples with replace = TRUE and fix set.seed(2086) at the top of the script.", codeOrFormula: "boot(data, stat_fn, R = 2000)" },
  { name: "Decision trees and pruning", short: "decision trees", week: 10, detail: "Gini impurity vs entropy splits and cost-complexity pruning with rpart/tree", pitfall: "growing an unpruned tree that memorises training noise", guidance: "Use cross-validated deviance or misclassification error to choose the smallest tree within one SE of the minimum." },
  { name: "k-Nearest Neighbours scaling", short: "k-NN scaling", week: 10, detail: "choosing k via CV and normalising features with different units", pitfall: "computing Euclidean distances when one column is in thousands and another is in [0, 1]", guidance: "Standardise numeric features using training-set mean and SD so no single scale dominates the distance metric." },
  { name: "RStudio, packages and R Markdown knitting", short: "RStudio & knitr", week: 1, detail: "installing CRAN packages, working directories and knitting PDF/HTML reports", pitfall: "hard-coding local absolute paths like C:/Users/... in submitted .R scripts", guidance: "Keep data files in the same folder as the script and use relative paths so markers can run your script cleanly." },
  { name: "Handling missing values and factors in R", short: "NAs and factors in R", week: 3, detail: "na.rm = TRUE, complete.cases() and relevel() for reference categories", pitfall: "getting NA from mean(x) because one entry is missing", guidance: "Inspect summary(df) early, document how many NAs exist and use relevel() when setting a meaningful baseline level." },
  { name: "Poisson regression for count data", short: "Poisson GLM", week: 9, detail: "log link, rate offsets and checking overdispersion", pitfall: "using OLS on skewed small counts that predict negative values", guidance: "Fit glm(y ~ x, family = poisson) and check residual deviance divided by df for signs of overdispersion." },
];

const FIT3171_TOPICS: readonly TopicEntry[] = [
  { name: "Conceptual vs logical ERD notation", short: "Crow's Foot ERDs", week: 1, detail: "mandatory vs optional participation and 1:M vs M:N cardinality", pitfall: "leaving many-to-many relationships unresolved in the logical model", guidance: "Resolve every M:N relationship into an associative entity before exporting the logical schema." },
  { name: "Associative entities and composite keys", short: "associative entities", week: 2, detail: "deciding when an intersection table gets its own attributes and surrogate key", pitfall: "omitting timestamp/sequence from the key when the same pair can repeat over time", guidance: "If the same two entities can interact multiple times, include the date/time or introduce a surrogate primary key." },
  { name: "Recursive relationships in Data Modeler", short: "recursive relationships", week: 2, detail: "modelling mentor/prerequisite hierarchies with a nullable self-referencing FK", pitfall: "making the self-referencing FK NOT NULL so the root row cannot be inserted", guidance: "Keep the recursive FK optional (nullable) and name it clearly for its role (e.g. parent_dept_id)." },
  { name: "Supertype and subtype hierarchies", short: "supertype/subtype", week: 3, detail: "disjoint vs overlapping arcs and single-table vs class-table implementation", pitfall: "forgetting a discriminator attribute when flattening subtypes into one table", guidance: "Include a type column with a CHECK constraint when collapsing subtypes, or share the same PK across subtype tables." },
  { name: "Surrogate keys vs natural candidate keys", short: "surrogate keys", week: 3, detail: "protecting the original business key with a UNIQUE constraint", pitfall: "adding a surrogate ID and forgetting to constrain the natural key columns", guidance: "Keep the surrogate column as PRIMARY KEY and declare a named UNIQUE constraint over the natural key attributes." },
  { name: "Functional dependencies and 1NF/2NF/3NF", short: "normalisation to 3NF", week: 4, detail: "identifying partial dependencies on composite keys and transitive dependencies", pitfall: "missing a transitive dependency between two non-key attributes like postcode -> suburb", guidance: "List every determinant explicitly, split partial dependencies for 2NF, then separate non-key determinants for 3NF." },
  { name: "BCNF vs 3NF decomposition", short: "BCNF decomposition", week: 4, detail: "checking when every non-trivial determinant is a superkey and preserving dependencies", pitfall: "assuming every 3NF relation is automatically in BCNF", guidance: "Check overlapping candidate keys; BCNF requires every LHS of a non-trivial FD to be a superkey." },
  { name: "Relational algebra operators", short: "relational algebra", week: 5, detail: "selection, projection, natural join, renaming and division", pitfall: "applying set difference or union to relations that are not union-compatible", guidance: "Filter with sigma before joining to keep expressions readable, and check matching column domains before set operations." },
  { name: "Oracle DDL constraints and script ordering", short: "DDL script order", week: 5, detail: "creating parent tables before child foreign keys and clean DROP TABLE headers", pitfall: "getting ORA-02270 because the referenced column lacks a PK or UNIQUE constraint", guidance: "Place DROP TABLE ... CASCADE CONSTRAINTS PURGE at the top and define parent tables (or separate ALTER TABLE FK blocks) cleanly." },
  { name: "Oracle DATE and TO_DATE format masks", short: "TO_DATE / TO_CHAR", week: 6, detail: "parsing dates explicitly with 'DD-Mon-YYYY HH24:MI' instead of session defaults", pitfall: "getting ORA-01843 or ORA-01861 when relying on NLS_DATE_FORMAT", guidance: "Always wrap date literals in TO_DATE('15-Oct-2026 14:30', 'DD-Mon-YYYY HH24:MI') so scripts work on any locale.", codeOrFormula: "TO_DATE('15-Oct-2026', 'DD-Mon-YYYY')" },
  { name: "Sequences and identity columns in Oracle", short: "Oracle sequences", week: 6, detail: "using seq.NEXTVAL in INSERT and seq.CURRVAL for matching child rows", pitfall: "calling CURRVAL before NEXTVAL has been invoked in the same session", guidance: "Insert the parent with seq.NEXTVAL first, then reference seq.CURRVAL in the immediately following child inserts." },
  { name: "INNER JOIN vs LEFT OUTER JOIN", short: "outer joins", week: 7, detail: "keeping unmatched parent rows while filtering child columns safely", pitfall: "putting a condition on the right-hand table in the WHERE clause, silently turning LEFT JOIN into INNER JOIN", guidance: "Place filters on the optional table inside the ON clause (or allow IS NULL in WHERE) so unmatched rows survive." },
  { name: "GROUP BY, HAVING and COUNT nuances", short: "GROUP BY & COUNT", week: 7, detail: "difference between COUNT(*), COUNT(col) and COUNT(DISTINCT col)", pitfall: "selecting a non-aggregated column missing from GROUP BY (ORA-00979)", guidance: "Every non-aggregate expression in SELECT must appear in GROUP BY; use COUNT(child.pk) after a LEFT JOIN to get 0 instead of 1." },
  { name: "NVL, COALESCE and NULL arithmetic", short: "NULL handling in SQL", week: 7, detail: "three-valued logic with IS NULL, NOT IN traps and formatting defaults", pitfall: "writing col = NULL or using NOT IN against a subquery that can return NULL", guidance: "Always test with IS NULL / IS NOT NULL, and prefer NOT EXISTS over NOT IN whenever the subquery column is nullable." },
  { name: "Correlated subqueries and EXISTS", short: "subqueries & EXISTS", week: 8, detail: "comparing correlated EXISTS against GROUP BY / HAVING solutions", pitfall: "returning multiple rows from a scalar subquery (ORA-01427)", guidance: "Use IN or EXISTS when a subquery can yield multiple rows, and alias both outer and inner tables clearly." },
  { name: "Set operators UNION, INTERSECT and MINUS", short: "SQL set operators", week: 8, detail: "UNION vs UNION ALL and sorting the combined output with one final ORDER BY", pitfall: "putting ORDER BY inside the first branch of a UNION", guidance: "Apply a single ORDER BY at the very end using column aliases from the first SELECT." },
  { name: "Views and inline views in Oracle", short: "views & CTEs", week: 8, detail: "using WITH (common table expressions) vs CREATE OR REPLACE VIEW", pitfall: "forgetting that Oracle does not support the AS keyword before table aliases", guidance: "Write `FROM student s` (no `AS` on table aliases in Oracle) and use CTEs to break multi-stage aggregations into clean steps." },
  { name: "Formatting SQL output and spool files", short: "spool & formatting", week: 6, detail: "SET ECHO ON, COLUMN formatting, LPAD/RPAD and saving clean .txt spool logs", pitfall: "forgetting SPOOL OFF at the end of the script so the file is empty or truncated", guidance: "Start with SPOOL output.txt and SET ECHO ON, run all statements cleanly, and finish with SPOOL OFF." },
  { name: "PL/SQL triggers and FOR EACH ROW", short: "PL/SQL triggers", week: 9, detail: "row-level vs statement-level triggers and reading :NEW / :OLD values", pitfall: "omitting FOR EACH ROW so :NEW raises a compilation error", guidance: "Use BEFORE INSERT OR UPDATE FOR EACH ROW for validation and RAISE_APPLICATION_ERROR(-20001, 'message') to reject bad writes." },
  { name: "Mutating table error ORA-04091", short: "ORA-04091 mutating table", week: 9, detail: "why a row-level trigger cannot SELECT from the same table being modified", pitfall: "querying the trigger's own table inside an AFTER UPDATE FOR EACH ROW trigger", guidance: "Inspect :NEW / :OLD directly when possible, or check whether a CHECK constraint or compound trigger is what the task asks for." },
  { name: "Stored procedures and exception handling", short: "PL/SQL procedures", week: 9, detail: "IN/OUT parameters, NO_DATA_FOUND and COMMIT boundaries", pitfall: "forgetting the trailing slash `/` after END; in SQL Developer scripts", guidance: "Terminate every PL/SQL block with a `/` on its own line and run SHOW ERRORS to diagnose PLS compilation messages." },
  { name: "Conflict serialisability and precedence graphs", short: "precedence graphs", week: 10, detail: "drawing edges for RW, WR and WW conflicts on the same data item", pitfall: "adding edges for two read operations on the same item", guidance: "Only pairs involving at least one write on the same item create directed edges; acyclic graph means conflict serialisable." },
  { name: "Transaction isolation levels in Oracle", short: "isolation levels", week: 10, detail: "READ COMMITTED vs SERIALIZABLE and preventing lost updates with SELECT FOR UPDATE", pitfall: "assuming READ COMMITTED prevents lost updates without row locking", guidance: "Use SELECT ... FOR UPDATE to lock target rows before computing the update, or set ISOLATION LEVEL SERIALIZABLE and handle ORA-08177." },
  { name: "Two-phase locking and deadlocks", short: "2PL & deadlocks", week: 10, detail: "growing/shrinking lock phases, strict 2PL and ORA-00060 deadlock detection", pitfall: "thinking basic 2PL prevents deadlocks as well as non-serialisable schedules", guidance: "Strict 2PL guarantees serialisability and avoids cascading aborts, while wait-for cycle detection resolves deadlocks." },
  { name: "Savepoints and partial rollbacks", short: "SAVEPOINT / ROLLBACK", week: 10, detail: "rolling back to a named savepoint without discarding earlier work in the transaction", pitfall: "running DDL (like CREATE TABLE) mid-transaction, which issues an implicit COMMIT in Oracle", guidance: "Keep DDL outside transaction blocks and name savepoints descriptively before risky DML steps." },
  { name: "Crash recovery: redo and undo logging", short: "redo/undo recovery", week: 10, detail: "replaying committed transactions forward and rolling back active transactions from the WAL", pitfall: "redoing transactions that never wrote a COMMIT record before the crash", guidance: "Undo every transaction still active at crash time (reverse log order), and redo every transaction committed after the last checkpoint." },
  { name: "B+-tree indexes and query execution plans", short: "indexes & EXPLAIN PLAN", week: 9, detail: "when composite indexes help range queries and why low-selectivity columns do full scans", pitfall: "putting the range column first in a composite index when another column has an equality filter", guidance: "Lead composite indexes with equality predicates and check cardinality in EXPLAIN PLAN before adding extra indexes." },
  { name: "MongoDB document modelling and aggregation", short: "MongoDB modelling", week: 8, detail: "embedding vs referencing arrays and building $match / $group / $project pipelines", pitfall: "forgetting to $unwind an embedded array before grouping on inner fields", guidance: "Filter early with $match, $unwind array subdocuments before $group, and verify field paths start with '$'.", codeOrFormula: "db.orders.aggregate([{ $match: ... }, { $group: ... }])" },
  { name: "Oracle VM, GlobalProtect and SQL Developer", short: "Oracle VM & VPN", week: 1, detail: "connecting to the shared Oracle instance and fixing ORA-28000 / ORA-00942", pitfall: "querying a shared schema table without prefixing the owner name", guidance: "Connect GlobalProtect first, verify the hostname/SID in SQL Developer, and prefix shared tables with their schema owner." },
  { name: "GitLab commits and repository structure", short: "GitLab workflow", week: 2, detail: "committing incremental work, resolving push rejections and rotating access tokens", pitfall: "only pushing one giant commit right before the deadline", guidance: "Commit after every task with clear messages; marking checks repository history as well as the final files." },
  { name: "Foreign key errors ORA-02291 and ORA-02292", short: "FK constraint errors", week: 6, detail: "parent key not found on INSERT vs child record found on DELETE", pitfall: "inserting child rows before parent rows are committed or loaded", guidance: "Load lookup/parent tables first, then child tables; delete in the reverse order unless ON DELETE CASCADE is specified." },
  { name: "Window functions RANK and ROW_NUMBER", short: "window functions", week: 8, detail: "ranking within groups using OVER (PARTITION BY ... ORDER BY ...)", pitfall: "filtering on RANK() directly in the WHERE clause instead of wrapping in an inline view", guidance: "Compute the window function inside a CTE or subquery, then filter `WHERE rnk = 1` in the outer SELECT." },
];

const MAT1830_TOPICS: readonly TopicEntry[] = [
  { name: "Propositional logic and truth tables", short: "truth tables", week: 1, detail: "checking tautologies, contradictions and logical equivalence", pitfall: "dropping parentheses and misapplying operator precedence between -> and <->", guidance: "Evaluate negations first, then conjunction/disjunction, then implication; build columns step by step." },
  { name: "Vacuous truth and implications", short: "implications", week: 1, detail: "distinguishing P -> Q from its converse Q -> P and contrapositive !Q -> !P", pitfall: "proving Q -> P when the question asks for P -> Q", guidance: "Check the direction of the arrow before starting; only the contrapositive is logically equivalent to P -> Q." },
  { name: "Laws of logic and CNF/DNF", short: "logical equivalences", week: 1, detail: "applying De Morgan's laws, absorption and distribution without truth tables", pitfall: "negating P -> Q as !P -> !Q instead of P ^ !Q", guidance: "Rewrite P -> Q as !P v Q first; then De Morgan gives !(P -> Q) === P ^ !Q immediately." },
  { name: "Nested quantifiers and negation", short: "predicate quantifiers", week: 2, detail: "why swapping forall and exists changes meaning", pitfall: "forgetting to flip every quantifier when pushing negation inward", guidance: "Push negation across one quantifier at a time: !forall x P(x) becomes exists x !P(x), and watch variable dependence." },
  { name: "Direct proof and divisibility", short: "direct proofs", week: 2, detail: "writing even/odd and divisibility assumptions using existential integers", pitfall: "reusing the same integer variable k for two independent even numbers", guidance: "Introduce distinct witnesses (a = 2k, b = 2m) and state clearly that k, m are integers." },
  { name: "Proof by contrapositive vs contradiction", short: "contrapositive & contradiction", week: 3, detail: "choosing the cleanest indirect proof structure", pitfall: "assuming P and !Q and then accidentally proving !P without noting the contradiction", guidance: "If assuming !Q directly leads to !P, present it as a contrapositive proof—it is shorter and easier to verify." },
  { name: "Counterexamples and disproving universal claims", short: "counterexamples", week: 2, detail: "finding one explicit witness in the stated domain where the predicate fails", pitfall: "picking a counterexample outside the domain (e.g. negative integer when domain is N)", guidance: "State the concrete value, verify it satisfies the hypothesis and domain, and show the conclusion fails." },
  { name: "Set operations and element-chasing proofs", short: "set proofs", week: 3, detail: "proving A = B via double inclusion (x in A => x in B and vice versa)", pitfall: "relying on a Venn diagram sketch as a formal proof", guidance: "Use Venn diagrams for intuition only; write out both subset directions by taking an arbitrary element x." },
  { name: "Power sets and Cartesian products", short: "power sets", week: 3, detail: "distinguishing element membership (in) from subset inclusion (subset) on P(A)", pitfall: "confusing the empty set {} with the singleton containing the empty set {{}}", guidance: "Remember |P(A)| = 2^|A| and every member of P(A) is itself a set, so {} in P(A) and {} subset P(A) are both true." },
  { name: "Injective, surjective and bijective functions", short: "injective/surjective", week: 4, detail: "proving f(a) = f(b) => a = b and constructing pre-images in the right domain", pitfall: "finding a pre-image x that is real when the domain is restricted to integers", guidance: "Always check that your constructed pre-image actually lies in the function's stated domain." },
  { name: "Function composition and inverses", short: "function composition", week: 4, detail: "proving properties of g o f from injectivity or surjectivity of f and g", pitfall: "assuming g o f injective implies g is injective", guidance: "If g o f is injective then f must be injective, while g need only be injective on the image of f." },
  { name: "Weak mathematical induction", short: "weak induction", week: 4, detail: "base case, explicit inductive hypothesis and algebraic step from k to k + 1", pitfall: "assuming P(k + 1) and working backwards to a true statement", guidance: "Start strictly from one side of P(k + 1), apply P(k) explicitly at the marked step, and reach the other side." },
  { name: "Strong mathematical induction", short: "strong induction", week: 5, detail: "handling recurrences or factorisation proofs that reference values earlier than k", pitfall: "not checking enough base cases to cover the smallest index referenced in the step", guidance: "Count how far back the step looks (e.g. k - 1 and k - 2) and verify every needed base case explicitly." },
  { name: "Structural induction on recursive sets", short: "structural induction", week: 5, detail: "proving properties of recursively defined strings, expressions and binary trees", pitfall: "missing one of the constructor rules in the inductive step", guidance: "Prove the property for every basis element, then verify each recursive constructor preserves it." },
  { name: "Modular arithmetic and congruence", short: "modular arithmetic", week: 5, detail: "reducing powers mod m and checking when multiplicative inverses exist", pitfall: "dividing both sides of ac === bc (mod m) when gcd(c, m) != 1", guidance: "You can cancel c modulo m only when gcd(c, m) = 1; otherwise divide the modulus by gcd(c, m) too." },
  { name: "Euclidean algorithm and Bezout's identity", short: "Euclidean algorithm", week: 5, detail: "back-substituting remainders to express gcd(a, b) = sa + tb", pitfall: "sign errors while expanding remainders backwards", guidance: "Check your final s and t by plugging them straight back into sa + tb = gcd(a, b)." },
  { name: "Binary relations and their properties", short: "relation properties", week: 6, detail: "testing reflexive, symmetric, antisymmetric and transitive on finite and infinite sets", pitfall: "thinking antisymmetric is the negation of symmetric", guidance: "A relation can be both symmetric and antisymmetric (like equality) or neither; check the exact implication." },
  { name: "Equivalence relations and partitions", short: "equivalence classes", week: 6, detail: "verifying RST and describing the quotient partition cleanly", pitfall: "leaving overlapping sets in what is claimed to be a partition", guidance: "Equivalence classes are non-empty, pairwise disjoint and cover the whole set; list one canonical representative per class." },
  { name: "Partial orders and Hasse diagrams", short: "posets & Hasse diagrams", week: 6, detail: "removing reflexive loops and transitive edges, and distinguishing minimal vs least elements", pitfall: "forgetting that a poset can have multiple minimal elements and no least element", guidance: "Draw edges only for direct covers (no intermediate element z with x < z < y)." },
  { name: "Pigeonhole principle", short: "pigeonhole principle", week: 7, detail: "identifying pigeons, boxes and the generalised ceil(N / k) bound", pitfall: "not proving that two items in the same box actually satisfy the desired property", guidance: "Define the exact mapping from pigeons to boxes first, count both sides, and state what a collision implies." },
  { name: "Sum rule, product rule and permutations", short: "counting principles", week: 7, detail: "avoiding overcounting when tasks overlap or elements repeat", pitfall: "multiplying choices when the number of options depends on an earlier choice", guidance: "Split into disjoint cases whenever the branching factor changes, and divide by symmetry factors only when every case is counted equally." },
  { name: "Combinations and binomial identities", short: "binomial coefficients", week: 7, detail: "combinatorial (story) proofs vs algebraic manipulation of C(n, k)", pitfall: "forgetting boundary cases k = 0 or k = n in Pascal's identity", guidance: "For a combinatorial proof, define one concrete set and show both sides count that exact same set in two ways." },
  { name: "Stars and bars with lower bounds", short: "stars and bars", week: 8, detail: "solving x_1 + ... + x_k = n with x_i >= 0 or x_i >= c_i", pitfall: "mixing up C(n + k - 1, k - 1) and C(n - 1, k - 1)", guidance: "Shift variables y_i = x_i - c_i first so every constraint becomes y_i >= 0, then apply C(N + k - 1, k - 1)." },
  { name: "Inclusion-exclusion principle", short: "inclusion-exclusion", week: 8, detail: "counting complements when upper bounds or forbidden patterns apply", pitfall: "dropping the alternating signs on triple intersections", guidance: "Define bad properties A_i clearly, compute |A_i|, |A_i cap A_j|, etc., and subtract from the universe size." },
  { name: "Discrete probability and Bayes' rule", short: "discrete probability", week: 8, detail: "uniform sample spaces, conditional probability and independent events", pitfall: "confusing mutually exclusive events with independent events", guidance: "Two events with positive probability cannot be both mutually exclusive and independent; check P(A cap B) = P(A)P(B)." },
  { name: "Expected value and linearity of expectation", short: "linearity of expectation", week: 8, detail: "using indicator random variables even when events are dependent", pitfall: "trying to compute the full joint distribution instead of summing indicators", guidance: "Linearity E[sum X_i] = sum E[X_i] holds regardless of independence—define 0/1 indicators for each trial." },
  { name: "Linear homogeneous recurrences", short: "characteristic equations", week: 9, detail: "solving distinct and repeated characteristic roots with initial conditions", pitfall: "forgetting the factor of n on a repeated root (A + Bn)r^n", guidance: "Always verify your closed form against a_0, a_1 and a_2 after solving for the constants.", codeOrFormula: "a_n = 4a_{n-1} - 4a_{n-2}" },
  { name: "Non-homogeneous recurrence relations", short: "non-homogeneous recurrences", week: 9, detail: "finding a particular solution and adjusting when the RHS resonates with a root", pitfall: "solving for the homogeneous constants before adding the particular solution", guidance: "Find a_n^(h) and a_n^(p) first, add them together, and ONLY then plug in the initial conditions." },
  { name: "Graph degrees and handshaking lemma", short: "handshaking lemma", week: 9, detail: "sum of degrees = 2|E| and why the number of odd-degree vertices is always even", pitfall: "forgetting that simple graphs cannot have self-loops or parallel edges", guidance: "Check whether the degree sequence sums to an even number and satisfies the maximum degree bound <= n - 1." },
  { name: "Bipartite graphs and odd cycles", short: "bipartite graphs", week: 9, detail: "2-colouring via BFS and proving non-bipartiteness by exhibiting an odd cycle", pitfall: "checking only triangles and missing a 5-cycle", guidance: "A graph is bipartite if and only if it contains no odd-length cycle; a 2-colouring proves yes, an odd cycle proves no." },
  { name: "Graph isomorphism invariants", short: "graph isomorphism", week: 10, detail: "comparing degree sequences, cycle lengths and neighbour degrees", pitfall: "concluding two graphs are isomorphic solely because they share the same degree sequence", guidance: "To prove non-isomorphism, exhibit one invariant that differs; to prove isomorphism, write an explicit edge-preserving bijection." },
  { name: "Euler trails and Hamilton cycles", short: "Euler vs Hamilton", week: 10, detail: "degree parity tests for Euler vs Dirac/structural arguments for Hamilton", pitfall: "using the odd-degree count test for Hamilton paths", guidance: "Euler depends on connected non-zero vertices having 0 or 2 odd degrees; Hamilton has no simple degree-parity equivalence." },
  { name: "Planar graphs and Euler's formula", short: "planar graphs", week: 10, detail: "v - e + f = 2, the e <= 3v - 6 bound and Kuratowski subgraphs K_5 / K_{3,3}", pitfall: "applying e <= 3v - 6 to a disconnected graph without checking components, or using it when e <= 2v - 4 is needed for triangle-free graphs", guidance: "If the graph has no triangles (like K_{3,3}), tighten the bound to e <= 2v - 4." },
  { name: "Graph colouring and chromatic number", short: "chromatic number", week: 10, detail: "lower-bounding chi(G) via cliques or odd cycles and exhibiting a valid colouring", pitfall: "claiming chi(G) = k after showing a k-colouring without proving k - 1 colours fail", guidance: "Every chromatic number proof needs two halves: a valid k-colouring (upper bound) and a reason k - 1 cannot work (lower bound)." },
  { name: "Trees, spanning trees and leaf counts", short: "trees", week: 10, detail: "equivalent characterisations of trees and proving every tree with n >= 2 has >= 2 leaves", pitfall: "assuming every connected graph with n - 1 edges needs no cycle check—it actually suffices!", guidance: "Any two of {connected, acyclic, n - 1 edges} imply the third; state which characterisation you invoke." },
];

const UNIT_SPECS: readonly UnitSpec[] = [
  {
    unit: 0,
    targetGenerated: 283, // + 52 hand-written = 335 total
    classCategory: "Applied sessions",
    hasSoftwareHelp: false,
    softwareTools: ["Python 3.12", "PyCharm", "VS Code", "autograder"],
    examLabel: "Final exam",
    examCategory: "Exams",
    locations: ["Matheson library", "Woodside 201", "LTB G81", "Menzies ground floor", "Zoom"],
    topics: FIT2004_TOPICS,
    assessmentTasks: {
      A1: { tasks: ["Q1", "Q2", "Q3", "complexity proof", "autograder", "edge cases"], focus: ["BFS traversal", "iterative DFS", "visited set vs list", "disconnected graphs", "loop invariant", "O(V + E) time bound"] },
      A2: { tasks: ["Q1", "Q2", "Q3", "memo table", "backtracking", "runtime"], focus: ["0/1 knapsack variant", "rolling O(nW) table", "toll shortest path", "Dijkstra with heapq", "Bellman-Ford negative weights", "fast stdin parsing"] },
    },
  },
  {
    unit: 1,
    targetGenerated: 228, // + 47 hand-written = 275 total
    classCategory: "Studios",
    extraClassCategory: "Tutorials",
    hasSoftwareHelp: true,
    softwareTools: ["RStudio", "R 4.4", "ggplot2", "boot package", "R Markdown", "knitr"],
    examLabel: "eExam",
    examCategory: "Exams",
    locations: ["Biomedical Sciences S3", "Woodside 120", "Menzies 340", "Matheson library", "Zoom"],
    topics: FIT2086_TOPICS,
    assessmentTasks: {
      A1: { tasks: ["Q1", "Q2", "Q3.1", "Q3.2", "Q4", "PDF formatting"], focus: ["Bayes rule derivation", "Taylor approximation", "expectation of independent RVs", "MLE algebra", "handwritten scans", "R script attachment"] },
      A2: { tasks: ["Q1", "Q2.1", "Q2.5", "Q2.6", "Q3", "diagnostics"], focus: ["OLS interpretation", "confidence intervals", "residual Q-Q plots", "log transform", "p-value wording", "rounding precision"] },
      A3: { tasks: ["Q1", "Q2.1", "Q2.4", "Q2.6", "Q3", "report"], focus: ["collinear predictors in lm()", "stepwise BIC selection", "logistic regression odds ratios", "1000 bootstrap resamples", "set.seed(2086)", "report presentation"] },
    },
  },
  {
    unit: 2,
    targetGenerated: 255, // + 45 hand-written = 300 total
    classCategory: "Workshops",
    hasSoftwareHelp: true,
    softwareTools: ["Oracle VM", "SQL Developer", "Oracle Data Modeler", "GlobalProtect VPN", "GitLab", "MongoDB"],
    examLabel: "Class test 2",
    examCategory: "Class tests",
    locations: ["Central 1", "LTB 305", "Matheson library", "Woodside lab", "Zoom"],
    topics: FIT3171_TOPICS,
    assessmentTasks: {
      A1: { tasks: ["Task 1", "Task 2", "ERD", "logical model", "schema script", "GitLab"], focus: ["associative entities", "recursive relationship", "surrogate keys", "3NF justification", "PDF data types export", "naming conventions"] },
      A2: { tasks: ["Q1", "Q3", "Q5", "Q7", "Task 4 MongoDB", "spool file"], focus: ["TO_DATE masks", "COUNT(*) vs COUNT(col)", "LEFT OUTER JOIN", "correlated subquery", "MongoDB insertMany", "AI declaration"] },
      A3: { tasks: ["Q1", "Q2", "Q3", "Q4", "PL/SQL", "Oracle VM"], focus: ["precedence graph conflicts", "READ COMMITTED + FOR UPDATE", "SERIALIZABLE comparison", "explicit SAVEPOINT handling", "redo/undo log recovery", "submission checklist"] },
    },
  },
  {
    unit: 3,
    targetGenerated: 257, // + 33 hand-written = 290 total
    classCategory: "Tutorials",
    hasSoftwareHelp: false,
    softwareTools: ["LaTeX", "Overleaf", "Moodle PDF upload"],
    examLabel: "Final exam",
    examCategory: "Exams",
    locations: ["Rotunda R1", "Menzies E561", "Woodside building", "Matheson library", "Zoom"],
    topics: MAT1830_TOPICS,
    assessmentTasks: {
      "Mid-semester test": { tasks: ["Q1", "Q2", "Q3", "Q4", "Q5", "revision"], focus: ["logic equivalence", "contrapositive vs converse", "set membership proofs", "bijection proof", "pigeonhole setup", "strong induction"] },
    },
  },
];

// Build assessment-linked subcategory specs directly from ASSESSMENTS so every subcategory
// corresponds to an existing assessment of that unit.
function assessmentLinksFor(unit: number): AssessmentLink[] {
  const spec = UNIT_SPECS.find((s) => s.unit === unit)!;
  const links: AssessmentLink[] = [];
  for (const a of ASSESSMENTS) {
    if (a.unit !== unit) continue;
    if (/attendance check-in/i.test(a.name)) continue;

    const assignMatch = /^Assignment (\d+)/i.exec(a.name);
    if (assignMatch) {
      const sub = `A${assignMatch[1]}`;
      const info = spec.assessmentTasks[sub];
      links.push({
        category: "Assignments",
        subcategory: sub,
        assessment: a,
        major: true,
        tasks: info?.tasks ?? ["Q1", "Q2", "Q3", "rubric", "submission"],
        focus: info?.focus ?? [a.name],
      });
      continue;
    }

    const quizMatch = /^((?:Weekly )?Quiz \d+)$/i.exec(a.name);
    if (quizMatch) {
      // Only create threads for quizzes that have already appeared well before now
      if (a.appears < 2) continue;
      links.push({
        category: "Quizzes",
        subcategory: quizMatch[1]!,
        assessment: a,
        major: false,
        tasks: ["Q1", "Q2", "Q4", "Q5", "Q7", "Q8", "timing"],
        focus: ["MCQ wording", "time limit", "review feedback", "worked answer"],
      });
      continue;
    }

    const labMatch = /^(Lab \d+) exercises$/i.exec(a.name);
    if (labMatch) {
      if (a.appears < 2) continue;
      links.push({
        category: "Labs",
        subcategory: labMatch[1]!,
        assessment: a,
        major: false,
        tasks: ["Task 1", "Task 2", "Task 3", "spool file", "GitLab push"],
        focus: ["shared schema access", "SQL syntax", "expected output", "submission deadline"],
      });
      continue;
    }

    const testMatch = /^(Class test \d+)/i.exec(a.name);
    if (testMatch) {
      links.push({
        category: "Class tests",
        subcategory: testMatch[1]!,
        assessment: a,
        major: true,
        tasks: ["scope", "sample test", "timing", "notation", "seating"],
        focus: [a.name.replace(/^Class test \d+:\s*/i, ""), "time management", "worked solutions"],
      });
      continue;
    }

    const psMatch = /^(Problem set \d+)$/i.exec(a.name);
    if (psMatch) {
      if (a.appears < 2) continue;
      links.push({
        category: "Problem sets",
        subcategory: psMatch[1]!,
        assessment: a,
        major: false,
        tasks: ["Q1", "Q2", "Q3", "Q4", "Q5", "LaTeX format"],
        focus: ["proof structure", "base case", "notation", "marking rubric"],
      });
      continue;
    }

    if (/^Mid-semester test$/i.test(a.name)) {
      const info = spec.assessmentTasks["Mid-semester test"];
      links.push({
        category: "Exams",
        subcategory: "Mid-semester test",
        assessment: a,
        major: true,
        tasks: info?.tasks ?? ["Q1", "Q2", "Q3", "format"],
        focus: info?.focus ?? ["exam scope", "practice test", "time limit"],
      });
    }
  }
  return links;
}

// --- Temporal density over the 70-day term ------------------------------------------------------

function buildDayWeights(unit: number): number[] {
  const weights = new Array<number>(70).fill(1.0);
  // Mid-semester break (daysAgo 22..28): much quieter, but still a few threads.
  for (let d = 22; d <= 28; d += 1) {
    weights[d] = 0.28;
  }
  // Last two weeks before exams: steady build-up.
  for (let d = 0; d <= 13; d += 1) {
    weights[d] += 1.6 * (1 - d / 16);
  }
  for (const a of ASSESSMENTS) {
    if (a.unit !== unit) continue;
    if (/attendance check-in/i.test(a.name)) continue;
    const dueAgo = -a.due;
    const isMajor = /Assignment|Class test|Mid-semester|Final/i.test(a.name);
    const span = isMajor ? 8 : 3;
    const peak = isMajor ? 5.5 : 1.3;
    const decay = isMajor ? 2.8 : 1.4;
    for (let offset = 0; offset <= span; offset += 1) {
      const d = Math.round(dueAgo + offset);
      if (d < 0 || d >= 70 || d > a.appears) continue;
      weights[d] += peak * Math.exp(-offset / decay);
    }
    // Small post-deadline ripple (extension/grades/wrong-file questions).
    if (isMajor && dueAgo >= 1 && dueAgo <= 69) {
      const after = Math.round(dueAgo - 1);
      if (after >= 0 && after < 70) weights[after] += 1.2;
    }
  }
  return weights;
}

function sampleDayFromWeights(rng: Rng, weights: readonly number[], minDay = 0, maxDay = 69): number {
  const lo = Math.max(0, Math.min(69, minDay));
  const hi = Math.max(lo, Math.min(69, maxDay));
  let total = 0;
  for (let d = lo; d <= hi; d += 1) total += weights[d]!;
  let roll = rng() * total;
  let chosen = lo;
  for (let d = lo; d <= hi; d += 1) {
    roll -= weights[d]!;
    if (roll <= 0) {
      chosen = d;
      break;
    }
  }
  const frac = 0.06 + rng() * 0.92;
  return round2(clamp(chosen + frac, 0.06, 70));
}

function topicsForAssessment(spec: UnitSpec, link: AssessmentLink): readonly TopicEntry[] {
  const dueAgo = -link.assessment.due;
  // Estimate the teaching week when the assessment is active (week 1..10).
  const approxWeek = dueAgo >= 29 ? clamp(Math.round(1 + (70 - dueAgo) / 7), 1, 6) : clamp(Math.round(7 + (21 - Math.max(0, dueAgo)) / 7), 7, 10);
  const windowMin = link.major ? Math.max(1, approxWeek - 3) : Math.max(1, approxWeek - 2);
  const windowMax = Math.min(10, approxWeek + 1);
  const matched = spec.topics.filter((t) => t.week >= windowMin && t.week <= windowMax);
  return matched.length >= 3 ? matched : spec.topics.filter((t) => t.week <= windowMax);
}

function sampleAssessmentDay(rng: Rng, link: AssessmentLink): number {
  const dueAgo = -link.assessment.due;
  const maxAgo = Math.min(70, link.assessment.appears);
  if (dueAgo <= 0) {
    // Upcoming assessment: concentrate in recent days up to appears.
    const upper = Math.min(maxAgo, link.major ? 14 : 7);
    const bias = Math.pow(rng(), 1.65); // bias toward today
    return round2(clamp(0.06 + bias * Math.max(0.5, upper - 0.06), 0.06, maxAgo));
  }
  // Past assessment: mostly the week before due, plus occasional post-deadline mark/feedback questions.
  const postChance = link.major ? 0.10 : 0.06;
  if (rng() < postChance && dueAgo > 1) {
    const postWindow = Math.min(dueAgo - 0.1, link.major ? 10 : 4);
    const candidate = clamp(dueAgo - 0.1 - rng() * postWindow, 0.06, maxAgo);
    // Keep post-test chatter out of the mid-semester break unless unavoidable.
    if (candidate >= 22 && candidate <= 28 && dueAgo > 28) {
      return round2(clamp(dueAgo + rng() * 3, 0.06, maxAgo));
    }
    return round2(candidate);
  }
  const lead = link.major ? 12 : 5;
  const offset = Math.pow(rng(), 1.55) * lead;
  const day = clamp(dueAgo + offset, 0.06, maxAgo);
  // If dueAgo sits right at the start of mid-semester break (e.g. day 27), lean slightly earlier into week 6.
  if (day >= 22 && day <= 27.5 && maxAgo >= 31 && rng() < 0.7) {
    return round2(clamp(28.5 + rng() * Math.min(8, maxAgo - 28.5), 0.06, maxAgo));
  }
  return round2(day);
}

function sampleTopicDay(rng: Rng, weights: readonly number[], week: number): number {
  // Teaching week 1..6 -> daysAgo ~70..29; break -> 28..22; week 7..10 -> 21..0.
  const weekStartAgo = week <= 6 ? 70 - (week - 1) * 7 : 21 - (week - 7) * 7;
  // Students ask about a topic from the week it is taught through exam revision.
  const minDay = rng() < 0.25 ? 0 : Math.max(0, weekStartAgo - 14);
  const maxDay = Math.min(69, weekStartAgo);
  return sampleDayFromWeights(rng, weights, minDay, maxDay);
}

// --- Author, vote and reply generation ----------------------------------------------------------

function pickStudent(rng: Rng, allowAnon = true): By {
  if (allowAnon && rng() < 0.30) return "anon";
  return pick(rng, STUDENT_NAME_POOL);
}

function pickNamedStudent(rng: Rng, exclude?: By): string {
  for (let tries = 0; tries < 6; tries += 1) {
    const candidate = pick(rng, STUDENT_NAME_POOL);
    if (candidate !== exclude) return candidate;
  }
  return STUDENT_NAME_POOL[0]!;
}

function pickStaff(rng: Rng, preferAdmin = false): StaffSlot {
  if (preferAdmin) return rng() < 0.65 ? "admin" : rng() < 0.5 ? "tutor" : "tutor2";
  const r = rng();
  if (r < 0.22) return "admin";
  if (r < 0.62) return "tutor";
  return "tutor2";
}

function sampleVotes(rng: Rng, kind: "question" | "post" | "announcement", isLong = false): number {
  if (isLong) return randInt(rng, 11, 38);
  const r = rng();
  if (kind === "announcement") {
    if (r < 0.28) return 0;
    if (r < 0.68) return randInt(rng, 1, 3);
    if (r < 0.88) return randInt(rng, 4, 9);
    return randInt(rng, 10, 34);
  }
  if (kind === "post") {
    if (r < 0.35) return 0;
    if (r < 0.74) return randInt(rng, 1, 3);
    if (r < 0.90) return randInt(rng, 4, 9);
    return randInt(rng, 10, 32);
  }
  // Question: heavily skewed toward 0..3 with an occasional viral question.
  if (r < 0.56) return 0;
  if (r < 0.86) return randInt(rng, 1, 3);
  if (r < 0.95) return randInt(rng, 4, 9);
  return randInt(rng, 10, 28);
}

const OP_THANKS = [
  "That cleared it up straight away, thanks!",
  "Makes much more sense now, appreciate the fast reply.",
  "Just tried that and it worked—thank you!",
  "Got it, thanks for confirming before I submitted.",
  "Ah, I completely missed that detail in the notes. Cheers!",
  "Thanks! That matches what I got when I redid the working.",
] as const;

const CLASSMATE_ME_TOO = [
  "Had the exact same question—glad someone asked.",
  "Thank you, this just saved me an hour of debugging.",
  "Following up: does the same rule apply in the next part too?",
  "Can confirm this worked on my machine as well.",
  "Wish I'd seen this thread before my session yesterday!",
  "Bookmarking this for exam revision, thanks.",
] as const;

const STAFF_FOLLOWUPS = [
  "Yes, the same convention holds across the rest of that task.",
  "Good catch—I'll mention this in this week's session too.",
  "Correct. Just state your assumption briefly in a line or two.",
  "Right, no need to over-complicate it once the base case is clear.",
  "Yes, markers look for the reasoning rather than a specific phrasing.",
  "Confirmed—we added a quick note on Moodle as well.",
] as const;

const STUDENT_PARTIAL_ANSWERS = [
  "From the lecture notes, I think the key is: {hint}",
  "I ran into this earlier—what worked for me was this: {hint}",
  "Pretty sure the tutor mentioned in class: {hint}",
  "Someone correct me if I'm wrong, but {hint}",
] as const;

const POST_REACTIONS = [
  "Count me in, see you there!",
  "Thanks for putting this together, super helpful.",
  "Is there a Zoom link for people off campus?",
  "This is way clearer than my own notes, appreciate it!",
  "Joining if there's still room—bringing past paper questions.",
  "Love this, saving it for SWOT vac.",
  "Can we go through the week 8 questions too?",
  "Legend, thank you for sharing!",
] as const;

const STAFF_POST_REPLIES = [
  "Great initiative—just remember individual assignment code still has to be your own work.",
  "Nice summary, thanks for sharing with the class.",
  "Good resource. Double-check the notation against our lecture notes for the exam.",
  "Thanks for posting this—feel free to ping a tutor if a question stumps the group.",
] as const;

const ANNOUNCEMENT_STUDENT_QUESTIONS = [
  "Thanks for the update! Will this be recorded?",
  "Does this change the deadline for people with short extensions?",
  "Where on Moodle is the updated file located?",
  "Just checking—does this apply to both on-campus and online cohorts?",
  "Will we get feedback before the next assessment is due?",
  "Is the format the same as last semester's version?",
] as const;

const ANNOUNCEMENT_STAFF_REPLIES = [
  "Yes, the recording goes up in the same Moodle folder within a couple of hours.",
  "Approved extensions keep their extra days counted from the updated deadline.",
  "Look under the Week 10 / Assessment section—refresh if the old version is cached.",
  "Yes, it applies to every cohort equally.",
  "That's the plan; we'll post a notice as soon as moderation wraps up.",
  "Same overall structure, with updated questions for this semester's syllabus.",
] as const;

function safeHour(rng: Rng, maxH: number, minH: number, desiredMax: number): number | null {
  const cap = Math.min(maxH, desiredMax);
  if (cap < minH) return null;
  return round2(minH + rng() * (cap - minH));
}

function buildQuestionPosts(rng: Rng, daysAgo: number, op: By, answerText: string, extraClarification?: string): DemoPost[] {
  const maxH = Math.max(0, daysAgo * 24 - 0.15);
  // Leave ~14% of recent questions (last 3 days) and ~3% of older questions unanswered.
  if (daysAgo <= 3 && rng() < 0.16) return [];
  if (daysAgo > 3 && rng() < 0.03) return [];
  if (maxH < 0.4) return [];

  const posts: DemoPost[] = [];
  const staff = pickStaff(rng, rng() < 0.25);
  const pattern = rng();

  if (pattern < 0.48) {
    // Direct staff endorsed answer, plus optional OP follow-up or nested Q&A.
    const h1 = safeHour(rng, maxH, 0.3, Math.min(18, maxH));
    if (h1 === null) return [];
    const ans: DemoPost = {
      kind: "answer",
      by: staff,
      h: h1,
      text: answerText,
      endorsed: rng() < 0.88,
      ...(rng() < 0.38 ? { votes: randInt(rng, 1, 7) } : {}),
    };
    if (rng() < 0.24 && h1 + 1.5 < maxH) {
      const hNested = safeHour(rng, maxH, h1 + 0.5, h1 + 8);
      if (hNested !== null) {
        const replyBy = rng() < 0.65 ? op : pickStudent(rng);
        ans.replies = [{ kind: "comment", by: replyBy, h: hNested, text: extraClarification ?? pick(rng, OP_THANKS) }];
        if (rng() < 0.45 && hNested + 1 < maxH) {
          const hStaffBack = safeHour(rng, maxH, hNested + 0.4, hNested + 6);
          if (hStaffBack !== null) {
            ans.replies.push({ kind: "comment", by: staff, h: hStaffBack, text: pick(rng, STAFF_FOLLOWUPS) });
          }
        }
      }
    }
    posts.push(ans);

    if (rng() < 0.45 && h1 + 0.8 < maxH) {
      const h2 = safeHour(rng, maxH, h1 + 0.5, h1 + 14);
      if (h2 !== null) {
        posts.push({ kind: "comment", by: rng() < 0.7 ? op : pickStudent(rng), h: h2, text: pick(rng, OP_THANKS) });
      }
    }
  } else if (pattern < 0.76) {
    // Student answers first, then staff confirms/endorses (sometimes nested).
    const h1 = safeHour(rng, maxH, 0.25, Math.min(6, maxH));
    if (h1 === null) return [];
    const helper = pickStudent(rng);
    const studentHint = pick(rng, STUDENT_PARTIAL_ANSWERS).replace("{hint}", answerText);
    const studentAns: DemoPost = {
      kind: "answer",
      by: helper,
      h: h1,
      text: studentHint,
      ...(rng() < 0.35 ? { votes: randInt(rng, 1, 4) } : {}),
    };
    const h2 = safeHour(rng, maxH, h1 + 0.5, h1 + 16);
    if (h2 !== null) {
      if (rng() < 0.55) {
        studentAns.endorsed = true;
        studentAns.replies = [{ kind: "comment", by: staff, h: h2, text: pick(rng, STAFF_FOLLOWUPS) }];
      } else {
        posts.push({ kind: "answer", by: staff, h: h2, text: answerText, endorsed: true, ...(rng() < 0.35 ? { votes: randInt(rng, 1, 6) } : {}) });
      }
    }
    posts.unshift(studentAns);
    if (rng() < 0.4 && h2 !== null && h2 + 0.6 < maxH) {
      const h3 = safeHour(rng, maxH, h2 + 0.4, h2 + 12);
      if (h3 !== null) {
        posts.push({ kind: "comment", by: op, h: h3, text: pick(rng, OP_THANKS) });
      }
    }
  } else {
    // Staff answer + classmate follow-up + staff confirmation.
    const h1 = safeHour(rng, maxH, 0.4, Math.min(14, maxH));
    if (h1 === null) return [];
    posts.push({ kind: "answer", by: staff, h: h1, text: answerText, endorsed: true, ...(rng() < 0.4 ? { votes: randInt(rng, 1, 8) } : {}) });
    const h2 = safeHour(rng, maxH, h1 + 0.6, h1 + 18);
    if (h2 !== null) {
      const classmate = pickStudent(rng);
      const comment: DemoPost = { kind: "comment", by: classmate, h: h2, text: pick(rng, CLASSMATE_ME_TOO) };
      if (rng() < 0.55 && h2 + 0.6 < maxH) {
        const h3 = safeHour(rng, maxH, h2 + 0.5, h2 + 10);
        if (h3 !== null) {
          comment.replies = [{ kind: "comment", by: staff, h: h3, text: pick(rng, STAFF_FOLLOWUPS) }];
        }
      }
      posts.push(comment);
    }
  }

  return posts;
}

function buildPostComments(rng: Rng, daysAgo: number, op: By): DemoPost[] {
  const maxH = Math.max(0, daysAgo * 24 - 0.15);
  if (maxH < 0.6 || rng() < 0.22) return [];
  const count = randInt(rng, 1, 4);
  const posts: DemoPost[] = [];
  let cursor = 0.4;
  for (let i = 0; i < count; i += 1) {
    const h = safeHour(rng, maxH, cursor, cursor + 12);
    if (h === null) break;
    cursor = h + 0.5;
    const isStaff = i === count - 1 && rng() < 0.32;
    const by: By = isStaff ? pickStaff(rng) : i === 1 && rng() < 0.4 ? op : pickStudent(rng);
    const text = isStaff
      ? pick(rng, STAFF_POST_REPLIES)
      : by === op
        ? "Updated the first post with the link and time—see everyone there!"
        : pick(rng, POST_REACTIONS);
    const comment: DemoPost = {
      kind: "comment",
      by,
      h,
      text,
      ...(rng() < 0.25 ? { votes: randInt(rng, 1, 5) } : {}),
    };
    if (rng() < 0.25 && h + 1 < maxH) {
      const hReply = safeHour(rng, maxH, h + 0.4, h + 6);
      if (hReply !== null) {
        comment.replies = [{ kind: "comment", by: op, h: hReply, text: "Sounds good, I'll save a seat near the whiteboards." }];
      }
    }
    posts.push(comment);
  }
  return posts;
}

function buildAnnouncementComments(rng: Rng, daysAgo: number, staff: StaffSlot): DemoPost[] {
  const maxH = Math.max(0, daysAgo * 24 - 0.15);
  if (maxH < 0.8 || rng() < 0.32) return [];
  const pairs = randInt(rng, 1, 2);
  const posts: DemoPost[] = [];
  let cursor = 0.5;
  for (let i = 0; i < pairs; i += 1) {
    const idx = randInt(rng, 0, ANNOUNCEMENT_STUDENT_QUESTIONS.length - 1);
    const hQ = safeHour(rng, maxH, cursor, cursor + 14);
    if (hQ === null) break;
    const comment: DemoPost = { kind: "comment", by: pickStudent(rng), h: hQ, text: ANNOUNCEMENT_STUDENT_QUESTIONS[idx]! };
    const hA = safeHour(rng, maxH, hQ + 0.4, hQ + 8);
    if (hA !== null) {
      if (rng() < 0.5) {
        comment.replies = [{ kind: "comment", by: staff, h: hA, text: ANNOUNCEMENT_STAFF_REPLIES[idx]! }];
      } else {
        posts.push(comment);
        posts.push({ kind: "comment", by: staff, h: hA, text: ANNOUNCEMENT_STAFF_REPLIES[idx]! });
        cursor = hA + 1;
        continue;
      }
    }
    posts.push(comment);
    cursor = (hA ?? hQ) + 1;
  }
  return posts;
}

function buildLongThreadPosts(rng: Rng, daysAgo: number, spec: UnitSpec, topics: readonly TopicEntry[], isQuestion: boolean): DemoPost[] {
  const maxH = Math.max(4, daysAgo * 24 - 0.2);
  const targetReplies = randInt(rng, 11, 17);
  const posts: DemoPost[] = [];
  let produced = 0;
  let cursor = 0.5;
  const step = Math.max(0.4, (Math.min(maxH, 120) - 1) / targetReplies);

  if (isQuestion) {
    const leadTopic = pick(rng, topics);
    const leadStaff = pickStaff(rng, true);
    const h0 = round2(Math.min(maxH * 0.12, 2.5));
    const leadAns: DemoPost = {
      kind: "answer",
      by: leadStaff,
      h: h0,
      text: `Summary for everyone hitting this: ${leadTopic.guidance} Check the rubric notes before submitting.`,
      endorsed: true,
      votes: randInt(rng, 6, 18),
      replies: [],
    };
    produced += 1;
    cursor = h0 + step;
    const nestedPairs = randInt(rng, 1, 2);
    for (let p = 0; p < nestedPairs && produced < targetReplies; p += 1) {
      const t = pick(rng, topics);
      const hAsk = round2(Math.min(maxH, cursor));
      cursor += step;
      leadAns.replies!.push({
        kind: "comment",
        by: pickStudent(rng),
        h: hAsk,
        text: `Quick check on ${t.short}: what if we run into ${t.pitfall}?`,
      });
      produced += 1;
      if (produced < targetReplies && cursor < maxH) {
        const hAns = round2(Math.min(maxH, cursor));
        cursor += step;
        leadAns.replies!.push({
          kind: "comment",
          by: pickStaff(rng),
          h: hAns,
          text: t.guidance,
        });
        produced += 1;
      }
    }
    posts.push(leadAns);
  }

  while (produced < targetReplies && cursor < maxH) {
    const t = pick(rng, topics);
    const h = round2(Math.min(maxH, cursor));
    cursor += step;
    const student = pickStudent(rng);
    const studentLines = [
      `On ${t.short}: is ${t.detail} tested in the main section?`,
      `I tripped over ${t.pitfall}—double-checking ${t.short} fixed it for me.`,
      `Adding a quick question about ${t.name}: do we need to show every intermediate step?`,
      `Thanks for keeping everything in one thread! Quick check on ${t.short} (${spec.examLabel} prep).`,
      `Anyone else seeing a slightly different result for ${t.short}?`,
    ];
    const entry: DemoPost = {
      kind: "comment",
      by: student,
      h,
      text: pick(rng, studentLines),
      ...(rng() < 0.3 ? { votes: randInt(rng, 1, 6) } : {}),
    };
    produced += 1;
    if (produced < targetReplies && cursor < maxH && rng() < 0.65) {
      const hReply = round2(Math.min(maxH, cursor));
      cursor += step;
      entry.replies = [
        {
          kind: "comment",
          by: rng() < 0.72 ? pickStaff(rng) : pickStudent(rng),
          h: hReply,
          text: t.guidance,
          ...(rng() < 0.3 ? { votes: randInt(rng, 1, 5) } : {}),
        },
      ];
      produced += 1;
    }
    posts.push(entry);
  }

  return posts;
}

// --- Template factories for questions, posts, announcements and megathreads ---------------------

interface ThreadDraft {
  type: "question" | "post" | "announcement";
  role: "student" | "tutor" | "admin";
  by: By;
  category: string;
  subcategory?: string;
  title: string;
  body: string;
  daysAgo: number;
  votes: number;
  pinned?: boolean;
  posts: DemoPost[];
}

function makeTopicQuestion(rng: Rng, spec: UnitSpec, weights: readonly number[], topic: TopicEntry): ThreadDraft {
  const daysAgo = sampleTopicDay(rng, weights, topic.week);
  const by = pickStudent(rng);
  const classCat = spec.extraClassCategory && rng() < 0.4 ? spec.extraClassCategory : spec.classCategory;
  const catRoll = rng();
  const category = catRoll < 0.56 ? "Lectures" : catRoll < 0.80 ? classCat : catRoll < 0.92 ? spec.examCategory : "General";
  const subcategory = category === "Class tests" ? (daysAgo > 25 ? "Class test 1" : "Class test 2") : undefined;

  const templates: ReadonlyArray<() => { title: string; body: string }> = [
    () => ({
      title: `Week ${topic.week}: ${topic.short} — quick clarification`,
      body: `Reviewing the week ${topic.week} notes on ${topic.name}. I'm stuck on ${topic.detail}—especially avoiding ${topic.pitfall}.${topic.codeOrFormula ? `\n\nExample from my notes: \`${topic.codeOrFormula}\`` : ""}`,
    }),
    () => ({
      title: `Why does ${topic.short} fail when ${topic.pitfall.split(",")[0]}?`,
      body: `Tried working through a practice example on ${topic.name} and kept hitting an issue with ${topic.pitfall}. Could someone explain the intuition behind ${topic.detail}?`,
    }),
    () => ({
      title: `${topic.name}: how much detail is expected?`,
      body: `For questions on ${topic.name} (${topic.detail}), do we need to derive everything from first principles or can we cite the week ${topic.week} result directly?`,
    }),
    () => ({
      title: `Confusion on ${topic.short} from week ${topic.week} ${classCat.toLowerCase()}`,
      body: `During the week ${topic.week} ${classCat.toLowerCase()}, we worked through ${topic.detail}. I still don't see why ${topic.pitfall} breaks the argument.`,
    }),
    () => ({
      title: `Is ${topic.short} examinable in ${spec.examLabel}?`,
      body: `Checking the scope for ${spec.examLabel}: will we be asked to work through ${topic.detail} by hand, or only conceptual questions on ${topic.name}?`,
    }),
    () => ({
      title: `Worked example check: ${topic.short}`,
      body: `I attempted the extra practice question on ${topic.name} focusing on ${topic.detail}, and my answer disagrees with the slide summary. Might this be because of ${topic.pitfall}?`,
    }),
    () => ({
      title: `Week ${topic.week} slide typo on ${topic.short}?`,
      body: `Looking at the ${topic.name} slides from week ${topic.week}, one intermediate line seems to skip over ${topic.detail}. Is that intentional shorthand or a typo?`,
    }),
    () => ({
      title: `Edge case in ${topic.short}`,
      body: `What happens in ${topic.name} when we hit the boundary case around ${topic.pitfall}? The lecture only showed the standard case.`,
    }),
    () => ({
      title: `Comparing approaches for ${topic.short}`,
      body: `The textbook and week ${topic.week} lecture present ${topic.detail} slightly differently. Which convention should we follow for assessments?`,
    }),
    () => ({
      title: `Step-by-step intuition for ${topic.name}`,
      body: `I can memorise the rule for ${topic.short}, but I'd rather understand why it works—specifically ${topic.detail}. Any simple mental model?`,
    }),
    () => ({
      title: `Practice question on ${topic.short} (week ${topic.week})`,
      body: `Working through the week ${topic.week} exercises on ${topic.name}.${topic.codeOrFormula ? ` Starting from \`${topic.codeOrFormula}\`, how` : " How"} do you structure the solution without running into ${topic.pitfall}?`,
    }),
    () => ({
      title: `${classCat} week ${topic.week}: ${topic.short} solution`,
      body: `In the ${classCat.toLowerCase()} solutions for ${topic.name}, why did the worked answer avoid ${topic.pitfall}? Would an alternative approach still get full marks?`,
    }),
  ];

  const { title, body } = pick(rng, templates)();
  const posts = buildQuestionPosts(rng, daysAgo, by, topic.guidance);
  return {
    type: "question",
    role: "student",
    by,
    category,
    ...(subcategory ? { subcategory } : {}),
    title,
    body,
    daysAgo,
    votes: sampleVotes(rng, "question"),
    posts,
  };
}

function makeAssessmentQuestion(rng: Rng, spec: UnitSpec, link: AssessmentLink, topic: TopicEntry): ThreadDraft {
  const daysAgo = sampleAssessmentDay(rng, link);
  const by = pickStudent(rng);
  const sub = link.subcategory;
  const task = pick(rng, link.tasks);
  const focus = pick(rng, link.focus);

  const templates: ReadonlyArray<() => { title: string; body: string; answer: string }> = [
    () => ({
      title: `${sub} ${task}: clarification on ${focus}`,
      body: `Working on ${task} of ${link.assessment.name}. For ${focus}, should we follow the exact convention from week ${topic.week} (${topic.short})?`,
      answer: `Yes—stick to the week ${topic.week} convention. ${topic.guidance}`,
    }),
    () => ({
      title: `${sub}: ${focus} edge case in ${task}`,
      body: `In ${sub} ${task}, what should happen if the input hits an edge case around ${focus}? The sample output doesn't cover that case.`,
      answer: `Handle the boundary cleanly and state your reasoning in a short comment. ${topic.guidance}`,
    }),
    () => ({
      title: `${sub} ${task}: can we use ${topic.short}?`,
      body: `Is it allowed to apply ${topic.name} directly in ${sub} ${task} (${focus}), or do we need to prove/implement it from scratch?`,
      answer: `You may use standard results from lectures up to week ${topic.week} as long as you verify the preconditions. ${topic.guidance}`,
    }),
    () => ({
      title: `${sub} rubric question about ${focus}`,
      body: `Checking the marking rubric for ${link.assessment.name} (${task}): how heavily is ${focus} weighted compared to the rest of the task?`,
      answer: `Both correctness and clear justification count under the ${task} rubric criteria—don't skip the explanation.`,
    }),
    () => ({
      title: `${sub} ${task}: stuck on ${topic.short}`,
      body: `My attempt at ${sub} ${task} keeps failing when ${topic.pitfall}. Has anyone else seen this while working on ${focus}?`,
      answer: `That's a very common trap on ${task}. ${topic.guidance}`,
    }),
    () => ({
      title: `${sub}: output format check for ${task}`,
      body: `For ${sub} ${task} (${focus}), do extra blank lines or slightly different formatting affect grading?`,
      answer: `Follow the exact format shown in the ${sub} spec sample; minor whitespace differences are fine unless the autograder specifies strict matching.`,
    }),
    () => ({
      title: `${sub}: ${topic.short} complexity / assumptions in ${task}`,
      body: `In ${sub} ${task}, do we need to justify ${topic.detail} explicitly, or is mentioning it alongside ${focus} enough?`,
      answer: `Include a concise 2–3 line justification covering ${topic.detail} so markers can award full credit.`,
    }),
    () => ({
      title: `${sub} submission check: ${focus}`,
      body: `Before uploading ${link.assessment.name}, should ${focus} be inside the main file or submitted separately for ${task}?`,
      answer: `Keep everything in the file list specified in the ${sub} submission box and test a clean run before finalising.`,
    }),
    () => ({
      title: `${sub} ${task}: discrepancy with sample on ${focus}`,
      body: `When I test ${sub} ${task} against the example for ${focus}, my numbers are slightly off. Could it be ${topic.pitfall}?`,
      answer: `Check ${topic.pitfall} first—that usually accounts for the small discrepancy on ${task}. ${topic.guidance}`,
    }),
    () => ({
      title: `${sub}: partial marks for ${task} (${focus})?`,
      body: `If our ${task} approach handles ${focus} properly but misses one corner case on ${topic.short}, is partial credit awarded?`,
      answer: `Yes, the rubric breaks ${task} into correctness, method and edge cases, so partial marks apply.`,
    }),
    () => ({
      title: `${sub} ${task}: linking ${topic.short} to ${focus}`,
      body: `Trying to connect ${topic.name} from week ${topic.week} to ${sub} ${task}. How does ${focus} interact with ${topic.detail}?`,
      answer: `${topic.guidance} Apply that directly to ${focus} in ${task}.`,
    }),
    () => ({
      title: `${sub} feedback / review question on ${task}`,
      body: `Looking over ${link.assessment.name} (${task}): could a tutor clarify the expected approach for ${focus} using ${topic.short}?`,
      answer: `The cleanest solution uses ${topic.short} directly. ${topic.guidance}`,
    }),
  ];

  const chosen = pick(rng, templates)();
  const posts = buildQuestionPosts(rng, daysAgo, by, chosen.answer);
  return {
    type: "question",
    role: "student",
    by,
    category: link.category,
    subcategory: sub,
    title: chosen.title,
    body: chosen.body,
    daysAgo,
    votes: sampleVotes(rng, "question"),
    posts,
  };
}

function makeSoftwareOrLogisticsQuestion(rng: Rng, spec: UnitSpec, weights: readonly number[], index: number): ThreadDraft {
  const daysAgo = sampleDayFromWeights(rng, weights, 0, 68);
  const by = pickStudent(rng);
  const unitCode = UNITS[spec.unit]!.code;
  const tool = pick(rng, spec.softwareTools);
  const loc = pick(rng, spec.locations);

  if (spec.hasSoftwareHelp && rng() < 0.55) {
    const swTemplates: ReadonlyArray<() => { title: string; body: string; answer: string }> = [
      () => ({
        title: `${tool} setup issue on macOS (${index})`.replace(` (${index})`, ` — week ${Math.max(1, 10 - Math.floor(daysAgo / 7))}`),
        body: `Trying to run ${tool} for ${unitCode} on a MacBook and getting a permissions/connection error. Anyone else run into this?`,
        answer: `Make sure you follow the updated ${tool} setup guide on Moodle and restart the client after updating credentials.`,
      }),
      () => ({
        title: `${tool} keeps timing out from off campus`,
        body: `Whenever I connect to ${tool} on home Wi-Fi it hangs after a few seconds. Works fine in ${loc}.`,
        answer: `Check that the university VPN is connected before launching ${tool}, and restart the session if your IP changed.`,
      }),
      () => ({
        title: `${tool} version mismatch with lab machines`,
        body: `My local ${tool} install is a newer minor release than the one in ${loc}. Will that break anything when tutors mark my files?`,
        answer: `Minor version differences are fine—just stick to the standard packages and features covered in the unit.`,
      }),
      () => ({
        title: `Exporting clean output from ${tool}`,
        body: `What's the cleanest way to export scripts and output logs from ${tool} without broken line wrapping?`,
        answer: `Use plain UTF-8 text or PDF export via the built-in menu and check the generated file before uploading to Moodle.`,
      }),
    ];
    const chosen = pick(rng, swTemplates)();
    return {
      type: "question",
      role: "student",
      by,
      category: "Software help",
      title: chosen.title,
      body: chosen.body,
      daysAgo,
      votes: sampleVotes(rng, "question"),
      posts: buildQuestionPosts(rng, daysAgo, by, chosen.answer),
    };
  }

  const weekNum = clamp(10 - Math.floor(daysAgo / 7), 1, 10);
  const logisticsTemplates: ReadonlyArray<() => { category: string; title: string; body: string; answer: string }> = [
    () => ({
      category: spec.classCategory,
      title: `Swapping week ${weekNum} ${spec.classCategory.toLowerCase()} stream`,
      body: `I have a timetable clash during my allocated ${spec.classCategory.toLowerCase()} in week ${weekNum}. Can I sit in on another stream at ${loc}?`,
      answer: `Yes, attend another stream this week and let the tutor know at the start so your attendance/marks are recorded.`,
    }),
    () => ({
      category: "General",
      title: `Week ${weekNum} consultation room in ${loc}?`,
      body: `Quick check on the week ${weekNum} consultation venue—is it still in ${loc} or online via Zoom?`,
      answer: `Consultations run in ${loc} with a parallel Zoom link posted in the Moodle Consultations block.`,
    }),
    () => ({
      category: "General",
      title: `Special consideration vs 2-day short extension for ${unitCode}`,
      body: `If I'm unwell for a couple of days in week ${weekNum}, should I submit the short extension form or full special consideration?`,
      answer: `Use the 2-day short extension for eligible assignments (no documentation needed); use special consideration for longer extensions or tests/labs.`,
    }),
    () => ({
      category: "Lectures",
      title: `Week ${weekNum} lecture audio quiet in recording`,
      body: `The Echo360 recording for week ${weekNum}'s ${unitCode} lecture is quite quiet after the 25-minute mark. Are annotated slides available?`,
      answer: `Annotated slides from week ${weekNum} are now uploaded under the lecture block, and we've flagged the room mic with AV support.`,
    }),
    () => ({
      category: spec.examCategory,
      title: `${spec.examLabel} past paper ${2022 + (index % 4)} Q${1 + (index % 5)} explanation`,
      body: `Working through the ${2022 + (index % 4)} ${unitCode} paper and got stuck on Q${1 + (index % 5)}. Is there a shorter way to structure the answer under exam time pressure?`,
      answer: `Focus on writing down the key definitions and setup first—half the marks on Q${1 + (index % 5)} come from setting up the right framework cleanly.`,
    }),
    () => ({
      category: "General",
      title: `Hurdle requirement check for ${unitCode}`,
      body: `Does ${unitCode} have a separate in-semester hurdle as well as the ${spec.examLabel} hurdle, or just an overall 50%?`,
      answer: `Check the Assessment Summary in the unit guide: both the overall 50% mark and any listed assessment hurdles must be met.`,
    }),
  ];

  const chosen = pick(rng, logisticsTemplates)();
  const subcategory = chosen.category === "Class tests" ? (daysAgo > 25 ? "Class test 1" : "Class test 2") : undefined;
  return {
    type: "question",
    role: "student",
    by,
    category: chosen.category,
    ...(subcategory ? { subcategory } : {}),
    title: chosen.title,
    body: chosen.body,
    daysAgo,
    votes: sampleVotes(rng, "question"),
    posts: buildQuestionPosts(rng, daysAgo, by, chosen.answer),
  };
}

function makeStudentPost(rng: Rng, spec: UnitSpec, weights: readonly number[], topic: TopicEntry, idx: number): ThreadDraft {
  const daysAgo = sampleTopicDay(rng, weights, topic.week);
  const by = pickStudent(rng);
  const unitCode = UNITS[spec.unit]!.code;
  const loc = pick(rng, spec.locations);
  const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
  const day = pick(rng, days);
  const times = ["10am–12pm", "1–3pm", "3–5pm", "5–7pm", "6–8pm"] as const;
  const time = pick(rng, times);

  const roll = rng();
  if (roll < 0.42) {
    // Resource / cheat sheet / worked summary post
    const resTemplates: ReadonlyArray<() => { category: string; title: string; body: string }> = [
      () => ({
        category: "Resources",
        title: `One-page summary: ${topic.name}`,
        body: `Put together a concise revision sheet for ${topic.name} covering ${topic.detail} and common traps like ${topic.pitfall}. Key takeaway: ${topic.guidance}`,
      }),
      () => ({
        category: "Resources",
        title: `Quick checklist for ${topic.short} questions`,
        body: `Sharing the 4-step checklist I've been using for week ${topic.week} (${topic.name}):\n1. Check assumptions before starting\n2. Watch out for ${topic.pitfall}\n3. Double-check ${topic.detail}\n4. Sanity-check on a tiny example.`,
      }),
      () => ({
        category: "Resources",
        title: `Interactive practice notes on ${topic.short}`,
        body: `Worked through five extra examples on ${topic.name} while preparing for ${spec.examLabel}. Biggest lightbulb moment: ${topic.guidance}`,
      }),
      () => ({
        category: "Resources",
        title: `Common mistakes to avoid in ${topic.short}`,
        body: `After losing marks on ${topic.short} earlier, I wrote down the main pitfalls—number one was ${topic.pitfall}. Hope this helps someone else avoid the same trap!`,
      }),
      () => ({
        category: "Lectures",
        title: `Visual intuition for week ${topic.week}: ${topic.short}`,
        body: `If anyone found ${topic.name} abstract in the lecture, drawing out a small 3-step example for ${topic.detail} made it click immediately. ${topic.guidance}`,
      }),
    ];
    const chosen = pick(rng, resTemplates)();
    return {
      type: "post",
      role: "student",
      by,
      category: chosen.category,
      title: chosen.title,
      body: chosen.body,
      daysAgo,
      votes: sampleVotes(rng, "post"),
      posts: buildPostComments(rng, daysAgo, by),
    };
  }

  if (roll < 0.76) {
    // Social / study group post
    const socialTemplates: ReadonlyArray<() => { category: string; title: string; body: string }> = [
      () => ({
        category: "Social",
        title: `${unitCode} week ${topic.week} study group — ${day} ${time}`,
        body: `Meeting at ${loc} on ${day} (${time}) to revise ${topic.name} and work through practice problems together. Drop a comment if you'd like to join!`,
      }),
      () => ({
        category: "Social",
        title: `Looking for a ${unitCode} revision partner (${topic.short})`,
        body: `Anyone keen to go over ${topic.name} and earlier ${spec.classCategory.toLowerCase()} sheets at ${loc} on ${day}? Happy to do Zoom too.`,
      }),
      () => ({
        category: "Social",
        title: `${spec.examLabel} past-paper session at ${loc} (${day})`,
        body: `Planning a timed past-paper run on ${day} ${time} in ${loc}, followed by comparing answers on ${topic.short}. All welcome!`,
      }),
      () => ({
        category: "Social",
        title: `Whiteboard session on ${topic.short} — ${day} afternoon`,
        body: `Booked a study room near ${loc} on ${day} ${time} to drill ${topic.detail} on the whiteboard. Ping below if you're coming.`,
      }),
      () => ({
        category: "Social",
        title: `Anyone else still thinking about ${topic.short} after ${spec.classCategory.toLowerCase()}?`,
        body: `Walked out of week ${topic.week} ${spec.classCategory.toLowerCase()} finally understanding ${topic.name}—only took three coffees and a whiteboard.`,
      }),
    ];
    const chosen = pick(rng, socialTemplates)();
    return {
      type: "post",
      role: "student",
      by,
      category: chosen.category,
      title: chosen.title,
      body: chosen.body,
      daysAgo,
      votes: sampleVotes(rng, "post"),
      posts: buildPostComments(rng, daysAgo, by),
    };
  }

  // General tips / debugging story / study reflection post
  const tipTemplates: ReadonlyArray<() => { category: string; title: string; body: string }> = [
    () => ({
      category: "General",
      title: `Tip for anyone debugging ${topic.short} in week ${topic.week}`,
      body: `Spent ages stuck on ${topic.pitfall}. Testing with a minimal 3-element case made the bug obvious immediately: ${topic.guidance}`,
    }),
    () => ({
      category: spec.classCategory,
      title: `Week ${topic.week} ${spec.classCategory.toLowerCase()} takeaway: ${topic.short}`,
      body: `Posting a quick recap from today's session on ${topic.name} for anyone who missed it: remember ${topic.guidance}`,
    }),
    () => ({
      category: spec.examCategory,
      title: `My ${unitCode} ${spec.examLabel} topic checklist (part ${(idx % 3) + 1}: ${topic.short})`,
      body: `Mapping out high-yield topics for ${spec.examLabel}. For ${topic.name}, make sure you can explain ${topic.detail} clearly without falling into ${topic.pitfall}.`,
    }),
    () => ({
      category: "General",
      title: `Useful ${pick(rng, spec.softwareTools)} shortcut for ${topic.short}`,
      body: `Small workflow tip while working on ${unitCode} week ${topic.week}: keeping a clean scratch template for ${topic.short} makes checking edge cases much faster.`,
    }),
  ];
  const chosen = pick(rng, tipTemplates)();
  const subcategory = chosen.category === "Class tests" ? (daysAgo > 25 ? "Class test 1" : "Class test 2") : undefined;
  return {
    type: "post",
    role: "student",
    by,
    category: chosen.category,
    ...(subcategory ? { subcategory } : {}),
    title: chosen.title,
    body: chosen.body,
    daysAgo,
    votes: sampleVotes(rng, "post"),
    posts: buildPostComments(rng, daysAgo, by),
  };
}

function makeStaffAnnouncement(
  rng: Rng,
  spec: UnitSpec,
  weights: readonly number[],
  links: readonly AssessmentLink[],
  topic: TopicEntry,
  idx: number,
): ThreadDraft {
  const staff = pickStaff(rng, rng() < 0.55);
  const role: "admin" | "tutor" = staff === "admin" ? "admin" : "tutor";
  const unitCode = UNITS[spec.unit]!.code;
  const loc = pick(rng, spec.locations);
  const weekNum = topic.week;

  // ~35% tied to a specific assessment, ~65% general / lecture / class / exam notices
  if (links.length > 0 && rng() < 0.35) {
    const link = pick(rng, links);
    const assessmentTopic = pick(rng, topicsForAssessment(spec, link));
    const daysAgo = sampleAssessmentDay(rng, link);
    const focus = pick(rng, link.focus);
    const annTemplates: ReadonlyArray<() => { title: string; body: string }> = [
      () => ({
        title: `${link.subcategory} FAQ roundup: ${focus}`,
        body: `We've had several questions about ${focus} in ${link.assessment.name}. Key reminder: ${assessmentTopic.guidance} Please check this thread before posting duplicate questions.`,
      }),
      () => ({
        title: `${link.subcategory} submission checklist and common pitfalls`,
        body: `With ${link.assessment.name} approaching, double-check your submission format and watch out for ${assessmentTopic.pitfall}. Verify your uploaded file on Moodle before pressing Submit.`,
      }),
      () => ({
        title: `${link.subcategory} marking update and feedback notes`,
        body: `Quick update on ${link.assessment.name}: tutors are working through moderation now. Most common area for improvement was ${focus}.`,
      }),
      () => ({
        title: `${link.subcategory} sample test update (${focus})`,
        body: `We've added an extra sanity-check example for ${focus} in ${link.assessment.name} on Moodle so you can verify edge cases before submitting.`,
      }),
    ];
    const chosen = pick(rng, annTemplates)();
    return {
      type: "announcement",
      role,
      by: staff,
      category: link.category,
      subcategory: link.subcategory,
      title: chosen.title,
      body: chosen.body,
      daysAgo,
      votes: sampleVotes(rng, "announcement"),
      posts: buildAnnouncementComments(rng, daysAgo, staff),
    };
  }

  const daysAgo = sampleTopicDay(rng, weights, weekNum);
  const generalAnns: ReadonlyArray<() => { category: string; title: string; body: string }> = [
    () => ({
      category: "Lectures",
      title: `Week ${weekNum} lecture slides and worked examples (${topic.short})`,
      body: `The week ${weekNum} slides covering ${topic.name} and annotated examples are now on Moodle. Pay special attention to ${topic.detail}.`,
    }),
    () => ({
      category: spec.classCategory,
      title: `Week ${weekNum} ${spec.classCategory.toLowerCase()} solutions posted`,
      body: `Worked solutions for week ${weekNum} (${topic.name}) are live on Moodle. Note the commentary on avoiding ${topic.pitfall}.`,
    }),
    () => ({
      category: "Announcements",
      title: `Week ${weekNum} consultation schedule and drop-in help`,
      body: `Consultations this week run in ${loc} and on Zoom (links in the Moodle Consultations block). Bring your working so tutors can give targeted feedback on ${topic.short}.`,
    }),
    () => ({
      category: "Announcements",
      title: `${unitCode} week ${weekNum} reminder and upcoming milestones`,
      body: `Quick week ${weekNum} check-in: we're covering ${topic.name} in lectures and practising ${topic.detail} in ${spec.classCategory.toLowerCase()}. Start early on upcoming deadlines.`,
    }),
    () => ({
      category: spec.examCategory,
      title: `${spec.examLabel} revision clinic: ${topic.short}`,
      body: `We're running a focused revision walkthrough on ${topic.name} (${topic.detail}) in ${loc}. Bring past-paper questions you'd like worked live.`,
    }),
    () => ({
      category: "General",
      title: `Errata for week ${weekNum} notes (${topic.short})`,
      body: `Thanks to the students who flagged a minor slip in the week ${weekNum} ${topic.name} notes. The PDF on Moodle has been refreshed (v${(idx % 3) + 2}).`,
    }),
  ];
  const chosen = pick(rng, generalAnns)();
  const subcategory = chosen.category === "Class tests" ? (daysAgo > 25 ? "Class test 1" : "Class test 2") : undefined;
  return {
    type: "announcement",
    role,
    by: staff,
    category: chosen.category,
    ...(subcategory ? { subcategory } : {}),
    title: chosen.title,
    body: chosen.body,
    daysAgo,
    votes: sampleVotes(rng, "announcement"),
    posts: buildAnnouncementComments(rng, daysAgo, staff),
  };
}

function makeLongThread(
  rng: Rng,
  spec: UnitSpec,
  links: readonly AssessmentLink[],
  slotIndex: number,
): ThreadDraft {
  const unitCode = UNITS[spec.unit]!.code;
  const loc = pick(rng, spec.locations);
  const majorLinks = links.filter((l) => l.major);

  if (slotIndex === 0 && majorLinks.length > 0) {
    const link = majorLinks[majorLinks.length - 1]!;
    const daysAgo = round2(clamp(Math.min(link.assessment.appears, Math.max(4, -link.assessment.due + 5)), 3.2, 48));
    const staff = pickStaff(rng, true);
    return {
      type: "announcement",
      role: staff === "admin" ? "admin" : "tutor",
      by: staff,
      category: link.category,
      subcategory: link.subcategory,
      title: `${link.subcategory} megathread: clarifications and edge cases`,
      body: `Use this thread for quick clarifications on ${link.assessment.name} so everyone can see the answers in one place. Keep private code snippets in private posts.`,
      daysAgo,
      votes: sampleVotes(rng, "announcement", true),
      posts: buildLongThreadPosts(rng, daysAgo, spec, spec.topics, false),
    };
  }

  if (slotIndex === 1) {
    const daysAgo = round2(3.5 + rng() * 6);
    const by = pickNamedStudent(rng);
    return {
      type: "question",
      role: "student",
      by,
      category: spec.examCategory,
      ...(spec.examCategory === "Class tests" ? { subcategory: "Class test 2" } : {}),
      title: `${unitCode} ${spec.examLabel} tricky past-paper questions thread`,
      body: `Thought it might help to collect the trickiest questions from the ${unitCode} past papers in one thread. Drop a question number and where you got stuck so we can work through them together.`,
      daysAgo,
      votes: sampleVotes(rng, "question", true),
      posts: buildLongThreadPosts(rng, daysAgo, spec, spec.topics, true),
    };
  }

  if (slotIndex === 2) {
    const daysAgo = round2(10 + rng() * 18);
    const by = pickNamedStudent(rng);
    return {
      type: "post",
      role: "student",
      by,
      category: "Social",
      title: `${unitCode} weekly study group sign-up and room share (${loc})`,
      body: `Organising a regular ${unitCode} study group in ${loc} for the second half of semester. Reply with the days you can make it and which topics you want to prioritise.`,
      daysAgo,
      votes: sampleVotes(rng, "post", true),
      posts: buildLongThreadPosts(rng, daysAgo, spec, spec.topics, false),
    };
  }

  const daysAgo = round2(5 + rng() * 14);
  const by = pickStudent(rng);
  const topic = pick(rng, spec.topics);
  return {
    type: "question",
    role: "student",
    by,
    category: "Lectures",
    title: `Deep-dive Q&A: ${topic.name} and how it connects to later weeks`,
    body: `Several of us were discussing ${topic.name} after class and realised we had half a dozen follow-up questions on ${topic.detail}. Could tutors weigh in on the edge cases below?`,
    daysAgo,
    votes: sampleVotes(rng, "question", true),
    posts: buildLongThreadPosts(rng, daysAgo, spec, spec.topics, true),
  };
}

// --- Public generator entry point ---------------------------------------------------------------

/**
 * Deterministically generates ~1,023 fictional Ed threads across units 0..3 so the demo forum
 * reaches realistic semester volume (~1,200 threads combined with hand-written ones).
 */
export function generatedThreads(): Thread[] {
  const rng = mulberry32(GENERATOR_SEED);
  const handWrittenTitlesByUnit = new Map<number, Set<string>>();
  for (const t of [...CORE_THREADS, ...MORE_THREADS]) {
    let set = handWrittenTitlesByUnit.get(t.unit);
    if (!set) {
      set = new Set<string>();
      handWrittenTitlesByUnit.set(t.unit, set);
    }
    set.add(t.title.trim().toLowerCase());
  }

  const out: Thread[] = [];
  let nextId = GENERATED_THREAD_ID_START;

  for (const spec of UNIT_SPECS) {
    const unit = UNITS[spec.unit];
    if (!unit || unit.ed === null) continue;

    const usedTitles = new Set<string>(handWrittenTitlesByUnit.get(spec.unit) ?? []);
    const weights = buildDayWeights(spec.unit);
    const links = assessmentLinksFor(spec.unit);
    const majorLinks = links.filter((l) => l.major);
    const minorLinks = links.filter((l) => !l.major);

    const total = spec.targetGenerated;
    // Target ~68% questions, ~23% posts, ~9% staff announcements so combined with hand-written
    // threads each unit lands right around 70% questions / 20% posts / 10% announcements.
    const longCount = 4;
    const announcementTarget = Math.round(total * 0.09) - 1; // 1 announcement is a long megathread
    const postTarget = Math.round(total * 0.23) - 1; // 1 post is a long study-group thread
    const questionTarget = total - longCount - announcementTarget - postTarget;

    const pushUnique = (produce: () => ThreadDraft): void => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const draft = produce();
        const norm = draft.title.trim().toLowerCase();
        if (usedTitles.has(norm)) continue;
        usedTitles.add(norm);
        out.push({
          id: nextId++,
          unit: spec.unit,
          title: draft.title,
          daysAgo: draft.daysAgo,
          role: draft.role,
          by: draft.by,
          type: draft.type,
          category: draft.category,
          ...(draft.subcategory ? { subcategory: draft.subcategory } : {}),
          body: draft.body,
          ...(draft.pinned ? { pinned: true } : {}),
          ...(draft.votes > 0 ? { votes: draft.votes } : {}),
          ...(draft.posts.length > 0 ? { posts: draft.posts } : {}),
        });
        return;
      }
      // Fallback with guaranteed unique week/topic qualifier if template space ever collides.
      const topic = pick(rng, spec.topics);
      const draft = produce();
      let candidate = `${draft.title} (${topic.short})`;
      let suffix = 2;
      while (usedTitles.has(candidate.trim().toLowerCase())) {
        candidate = `${draft.title} — ${topic.short} #${suffix++}`;
      }
      usedTitles.add(candidate.trim().toLowerCase());
      out.push({
        id: nextId++,
        unit: spec.unit,
        title: candidate,
        daysAgo: draft.daysAgo,
        role: draft.role,
        by: draft.by,
        type: draft.type,
        category: draft.category,
        ...(draft.subcategory ? { subcategory: draft.subcategory } : {}),
        body: draft.body,
        ...(draft.votes > 0 ? { votes: draft.votes } : {}),
        ...(draft.posts.length > 0 ? { posts: draft.posts } : {}),
      });
    };

    // 1. Long threads (11-17 replies each).
    for (let slot = 0; slot < longCount; slot += 1) {
      pushUnique(() => makeLongThread(rng, spec, links, slot));
    }

    // 2. Staff announcements.
    for (let i = 0; i < announcementTarget; i += 1) {
      pushUnique(() => makeStaffAnnouncement(rng, spec, weights, links, pick(rng, spec.topics), i));
    }

    // 3. Student posts (resources, study groups, social, tips).
    for (let i = 0; i < postTarget; i += 1) {
      pushUnique(() => makeStudentPost(rng, spec, weights, pick(rng, spec.topics), i));
    }

    // 4. Student questions: ~52% assessment-linked, ~38% syllabus topics, ~10% software/logistics/exam.
    const assignmentLinks = links.filter((l) => l.category === "Assignments");
    const nonAssignmentMajor = majorLinks.filter((l) => l.category !== "Assignments");
    const unitStartIndex = out.length;
    for (let i = 0; i < questionTarget; i += 1) {
      pushUnique(() => {
        const bucketRoll = rng();
        if (bucketRoll < 0.52 && links.length > 0) {
          let link: AssessmentLink;
          if (assignmentLinks.length > 0) {
            const pickRoll = rng();
            if (pickRoll < 0.56) link = pick(rng, assignmentLinks);
            else if (nonAssignmentMajor.length > 0 && pickRoll < 0.74) link = pick(rng, nonAssignmentMajor);
            else link = pick(rng, minorLinks.length > 0 ? minorLinks : links);
          } else {
            // Units whose primary weekly deliverables are Problem sets (MAT1830).
            link =
              minorLinks.length > 0 && (majorLinks.length === 0 || rng() < 0.74)
                ? pick(rng, minorLinks)
                : pick(rng, majorLinks.length > 0 ? majorLinks : links);
          }
          return makeAssessmentQuestion(rng, spec, link, pick(rng, topicsForAssessment(spec, link)));
        }
        if (bucketRoll < 0.90) {
          return makeTopicQuestion(rng, spec, weights, pick(rng, spec.topics));
        }
        return makeSoftwareOrLogisticsQuestion(rng, spec, weights, i);
      });
    }

    // Guarantee roughly 10% of recent questions (last 3 days) remain unanswered in every unit.
    const recentQuestions = out
      .slice(unitStartIndex)
      .filter((t) => t.type === "question" && t.daysAgo <= 3)
      .sort((a, b) => a.daysAgo - b.daysAgo);
    const targetUnanswered = Math.max(2, Math.round(recentQuestions.length * 0.10));
    let unansweredCount = recentQuestions.filter((t) => !t.posts || t.posts.length === 0).length;
    for (const t of recentQuestions) {
      if (unansweredCount >= targetUnanswered) break;
      if (t.posts && t.posts.length > 0) {
        delete t.posts;
        unansweredCount += 1;
      }
    }
  }

  return out;
}
