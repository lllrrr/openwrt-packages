# Validate all input before it can reach nft or dnsmasq.
function ipv4(s,    n,a,i,m,b,p) {
    n=split(s,b,"/")
    if (n>2 || (kind=="ip" && n!=1) || (kind=="cn" && n!=2)) return 0
    p=32
    if (n==2) {
        if (b[2] !~ /^[1-9][0-9]?$/ || b[2]+0>32) return 0
        p=b[2]+0
    }
    if (kind=="cn" && p<9) return 0
    if (split(b[1],a,"[.]")!=4) return 0
    m=0
    for (i=1;i<=4;i++) {
        if (a[i] !~ /^(0|[1-9][0-9]?[0-9]?)$/ || a[i]+0>255) return 0
        m=m*256+a[i]
    }
    if (kind=="cn") volume+=2^(32-p)
    return (m % (2^(32-p)))==0
}
function domain(s,    n,a,i) {
    if (length(s)>253 || s !~ /[a-z]/) return 0
    n=split(s,a,"[.]")
    if (n<2) return 0
    for(i=1;i<=n;i++) if (length(a[i])>63 || a[i] !~ /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/) return 0
    return 1
}
{
    sub(/\r$/,"")
    if (kind=="domain") { $0=tolower($0); sub(/[.]$/,""); ok=domain($0) }
    else ok=ipv4($0)
    if (!ok || NR>60000) exit 1
    if (!seen[$0]++) { print; count++ }
}
END {
    if (kind=="cn" && (count<1000 || volume<150000000 || volume>500000000)) exit 1
    if (kind=="ip" && NR!=1) exit 1
}
