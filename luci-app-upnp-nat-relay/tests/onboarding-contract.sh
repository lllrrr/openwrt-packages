#!/bin/sh
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
PKG="$ROOT/package/luci-app-upnp-nat-relay"
RES="$PKG/htdocs/luci-static/resources"
UI="$RES/view/upnp-nat-relay"
ONBOARDING="$RES/upnp-nat-relay/onboarding.js"
OVERVIEW="$UI/overview.js"
SETTINGS="$UI/settings.js"
WIZARD="$UI/wizard.js"
CSS="$RES/upnp-nat-relay/upnp-nat-relay.css"
UTILS="$RES/upnp-nat-relay/utils.js"
ACL="$PKG/root/usr/share/rpcd/acl.d/luci-app-upnp-nat-relay.json"
CONFIG="$PKG/root/etc/config/upnp_nat_relay"
ZH_PO="$PKG/po/zh_Hans/upnp-nat-relay.po"
EN_PO="$PKG/po/en/upnp-nat-relay.po"
POT="$PKG/po/templates/upnp-nat-relay.pot"

fail() { echo "FAIL: $*" >&2; exit 1; }

[ -f "$ONBOARDING" ] || fail 'shared onboarding module is missing'
grep -q "ONBOARDING_SECTION = 'onboarding'" "$ONBOARDING" || fail 'onboarding section name changed'
grep -q "BASIC_GUIDE_ID = 'basic'" "$ONBOARDING" || fail 'basic guide ID missing'
grep -q "SETTINGS_GUIDE_ID = 'page:settings'" "$ONBOARDING" || fail 'settings page guide ID missing'
grep -q 'function hasDismissedGuide' "$ONBOARDING" || fail 'guide dismissal check missing'
grep -q 'opts.preserveReplay' "$ONBOARDING" || fail 'page-local dismissal must preserve replay state'
grep -q 'function markSeen' "$ONBOARDING" || fail 'guide dismiss persistence missing'
grep -q 'function resetSeen' "$ONBOARDING" || fail 'guide reset persistence missing'
grep -q 'function setSetupDone' "$ONBOARDING" || fail 'wizard setup completion persistence missing'

grep -q "upnp-nat-relay.onboarding as onboarding" "$OVERVIEW" || fail 'overview does not load onboarding state'
grep -q 'var replayGuide = !!guideState.replay;' "$OVERVIEW" || fail 'overview does not read replay state'
grep -q 'var guideVisible = replayGuide || (!basicGuideSeen && !(guideComplete && canPersistGuide));' "$OVERVIEW" || fail 'overview guide does not auto-hide after completion while honoring replay'
grep -q '!replayGuide && !basicGuideSeen && guideComplete && canPersistGuide' "$OVERVIEW" || fail 'overview does not persist completion automatically'
grep -q "ONBOARDING_REPLAY_OPTION = 'replay'" "$ONBOARDING" || fail 'onboarding replay option missing'
grep -q 'persistState(ids, false)' "$ONBOARDING" || fail 'dismissing guide must clear replay state'
grep -q 'persistState(ids, true)' "$ONBOARDING" || fail 'showing guide again must set replay state'
grep -q "option replay '0'" "$CONFIG" || fail 'default config lacks replay option'
grep -q "data-ubr-guide-dismiss" "$OVERVIEW" || fail 'overview guide has no hide control'
grep -q "data-ubr-guide-step" "$OVERVIEW" || fail 'overview guide has no step list'
grep -q 'function pageUrl' "$UTILS" || fail 'shared absolute page URL helper missing'
grep -q "L.url('admin/services/upnp_nat_relay/'" "$UTILS" || fail 'page URL helper must build a full LuCI URL'
for target in wizard diagnostics mappings settings; do
	grep -q "utils.pageUrl('$target')" "$OVERVIEW" || fail "overview guide link is not an absolute LuCI URL: $target"
done
if grep -q "action: { href: '[a-z]" "$OVERVIEW"; then
	fail 'overview still contains a relative guide URL'
fi
grep -q "guideVisible ? E('strong'" "$OVERVIEW" || fail 'overview status banner does not switch to compact strong text with the guide'
grep -q 'var bannerChildren = \[' "$OVERVIEW" || fail 'overview status banner must assemble children conditionally'
grep -q 'if (!guideVisible)' "$OVERVIEW" || fail 'overview status banner description is not gated by guide visibility'
if grep -q "? null : E('p'" "$OVERVIEW"; then
	fail 'overview passes a null banner child into E(), which renders literal null text'
fi
grep -q 'callApplyUci' "$UTILS" || fail 'shared apply does not confirm immediately after uci apply'
grep -q 'callConfirmUci' "$UTILS" || fail 'shared apply is missing explicit UCI confirm'

grep -q "upnp-nat-relay.onboarding as onboarding" "$SETTINGS" || fail 'settings does not load onboarding state'
grep -q "data-ubr-guide-dismiss" "$SETTINGS" || fail 'settings guide has no hide control'
grep -q 'onboarding.markSeen(onboarding.SETTINGS_GUIDE_ID' "$SETTINGS" || fail 'settings guide dismissal must stay page-local'
grep -q 'settingsGuideVisible' "$SETTINGS" || fail 'settings guide must honor page-local dismissal and replay'
grep -q 'onboarding.hasDismissedGuide(seenGuides)' "$SETTINGS" || fail 'settings show-guide-again entry must appear after any dismissal'
grep -q "data-ubr-guide-reset" "$SETTINGS" || fail 'settings has no show-guide-again control'
grep -q 'insertBefore(resetGuideButton, resetField.firstChild)' "$SETTINGS" || fail 'show-guide-again button must render above its native description'
grep -q "_guide_reset" "$SETTINGS" || fail 'settings reset field missing'
grep -q "utils.pageUrl('wizard')" "$SETTINGS" || fail 'settings guide link is not an absolute LuCI URL'
grep -q "utils.pageUrl('overview')" "$SETTINGS" || fail 'settings setup-complete guide link is not an absolute LuCI URL'
grep -q 'Setup is saved. This page is for later adjustments' "$SETTINGS" || fail 'settings guide does not adapt after setup completes'
grep -q "window.location.href = utils.pageUrl('overview')" "$SETTINGS" || fail 'show-guide-again must return to Overview like the sibling plugins'
if grep -q "'href': 'wizard'" "$SETTINGS"; then
	fail 'settings still contains a relative wizard URL'
fi
grep -q 'handleSaveApply: function' "$SETTINGS" || fail 'native save flow was replaced'

if grep -REn "(href|'href'): '(wizard|settings|overview|mappings|diagnostics|network|security)'" "$UI"/*.js "$RES/upnp-nat-relay"/*.js; then
	fail 'relative LuCI page link found; use utils.pageUrl()'
fi

grep -q "upnp-nat-relay.onboarding as onboarding" "$WIZARD" || fail 'wizard does not load onboarding module'
grep -q 'onboarding.setSetupDone()' "$WIZARD" || fail 'wizard does not record setup completion'

grep -q "config guide 'onboarding'" "$CONFIG" || fail 'default config lacks onboarding section'
grep -q "option seen ''" "$CONFIG" || fail 'default config lacks empty seen option'
grep -q "option setup '0'" "$CONFIG" || fail 'default config lacks setup option'
grep -q '"uci": \[ "add", "apply", "confirm", "delete", "order", "rename", "set" \]' "$ACL" || fail 'ACL cannot persist onboarding state through uci'
grep -q '"uci": \[ "changes", "get" \]' "$ACL" || fail 'ACL cannot read onboarding state through uci'

grep -q '\.ubr-guide-next' "$CSS" || fail 'guide card styles missing'
grep -q 'ui=env-disclosure-8' "$UTILS" || fail 'CSS cache key was not bumped for env disclosure styles'

for po in "$ZH_PO" "$EN_PO" "$POT"; do
	grep -q '^msgid "Hide guide"$' "$po" || fail "PO template missing hide-guide string: $po"
	grep -q '^msgid "Show beginner guide again"$' "$po" || fail "PO template missing show-guide-again string: $po"
	grep -q '^msgid "Start here"$' "$po" || fail "PO template missing start-here string: $po"
	grep -q '^msgid "Setup is saved. This page is for later adjustments; return to Overview to check service status and mappings."$' "$po" || fail "PO template missing setup-complete guide string: $po"
	grep -q '^msgid "Back to overview"$' "$po" || fail "PO template missing back-to-overview string: $po"
done
grep -q '^msgstr "收起引导"$' "$ZH_PO" || fail 'Chinese hide-guide translation missing'
grep -q '^msgstr "重新显示引导"$' "$ZH_PO" || fail 'Chinese show-guide-again translation missing'
grep -q '^msgstr "从这里开始"$' "$ZH_PO" || fail 'Chinese start-here translation missing'
grep -q '^msgstr "返回概览"$' "$ZH_PO" || fail 'Chinese back-to-overview translation missing'

echo 'PASS: UPnP onboarding contract'
