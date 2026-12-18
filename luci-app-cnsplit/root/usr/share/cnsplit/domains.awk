# Validate every downloaded field. Never pass an upstream directive to dnsmasq.
{
    sub(/\r$/, "")
    if (source && /^#/) next
    if (source) {
        if ($0 !~ /^server=\/[a-z0-9.-]+\/114\.114\.114\.114$/) exit 1
        sub(/^server=\//, ""); sub(/\/.*/, "")
    }
    if (length($0)>253 || $0 !~ /[a-z]/ || $0 !~ /^[a-z0-9.-]+$/ || $0 ~ /(^|[.])-|-([.]|$)|^[.]|[.]$|[.][.]/) exit 1
    if (index($0,".")==0 && $0 !~ /^(cn|top|wang|xn--55qx5d|xn--fiqs8s|xn--io0a7i)$/) exit 1
    n=split($0,labels,"[.]")
    for (i=1;i<=n;i++) if(length(labels[i])>63) exit 1
    if (++total>180000) exit 1
    if ($0=="baidu.com" || $0=="qq.com" || $0=="cn") anchors[$0]=1
    if (source && seen[$0]++) exit 1
    print
}
END { if (total<80000 || !anchors["baidu.com"] || !anchors["qq.com"] || !anchors["cn"]) exit 1 }
