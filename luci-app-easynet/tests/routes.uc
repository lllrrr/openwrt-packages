// SPDX-License-Identifier: MIT
// scripts/check.sh prepends the unmodified planner functions from model.uc.
const pool = parse('10.237.0.0/16', 'net');
const cfg = {
    wg:'10.236.2.1/24', lan:'10.236.10.0/24', mobile:'1', share:'1', compact:'0',
    branches:[{ nets:['10.237.20.0/24', '10.237.30.0/24'] },
              { nets:['10.237.40.0/24', '192.168.5.0/24'] }]
};
const v = {config:cfg, pools:[pool], et:'10.236.0.0/24', outside:['192.168.5.0/24']};

let plans = branchPlans(v);
check(index(plans[0], v.outside[0]) >= 0 && index(plans[1], v.outside[0]) < 0,
      'outside-pool ownership');
check(index(plans[0], v.et) >= 0 && index(plans[0], cfg.lan) >= 0, 'HQ and endpoint routes');
for (let i = 0; i < length(plans); i++) {
    let local = cfg.branches[i].nets, covered = 0;
    for (let cidr in plans[i]) {
        let n = parse(cidr, 'route');
        if (n.lo < pool.lo || n.hi > pool.hi) continue;
        covered += n.hi - n.lo + 1;
        for (let subnet in local) {
            let site = parse(subnet, 'net');
            check(n.hi < site.lo || n.lo > site.hi, 'route includes a local LAN');
        }
    }
    check(covered == 65536 - (i == 0 ? 512 : 256), 'incorrect split coverage');
}

let before = join(',', plans[0]);
push(cfg.branches, { nets:['10.237.50.0/24'] });
check(before == join(',', branchPlans(v)[0]), 'new site changed existing peer routes');
cfg.compact = '1';
check(index(branchPlans(v)[0], pool.cidr) >= 0, 'missing aggregate');
cfg.share = '0';
check(join(',', branchPlans(v)[0]) == '10.236.2.1/32,10.236.10.0/24,10.236.0.0/24',
      'unexpected branch route when sharing is off');
cfg.mobile = '0';
check(join(',', branchPlans(v)[0]) == '10.236.2.1/32,10.236.10.0/24',
      'unexpected endpoint route when mobile access is off');

for (let bad in ['192.168.4.7/24', '10.0.0.0/33', '8.8.8.0/24', '10.256.0.0/24']) {
    let rejected = false;
    try { parse(bad, 'net'); } catch (e) { rejected = true; }
    check(rejected, 'unexpectedly accepted ' + bad);
}
print("PASS: ucode subnet parsing, pool exclusions, growth and policy switches\n");
