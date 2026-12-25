local m, s, o
local sys = require "luci.sys"
local uci = require("luci.model.uci").cursor()

local function get_interface_list()
    local ifaces = {}
    uci:foreach("network", "interface", function(s)
        if s[".name"] ~= "loopback" and s.proto then
            if s.device then
                ifaces[#ifaces + 1] = s.device
            end
        end
    end)
    table.sort(ifaces)
    return ifaces
end

m = Map("devicemanager", translate("Client Management Settings"),
	translate("Note: Restart the service if the page does not display correctly after changing network settings."))
s = m:section(TypedSection, "devicemanager", translate("General Settings"))
s.anonymous = true
s.addremove = false

o = s:option(DummyValue, "_tabs")
o.rawhtml = true
o.value = [[<style>.cbi-tabmenu, ul.tabs { display: none !important; }</style>
<div style="display:flex;justify-content:flex-end;margin-bottom:4px">
<div style="display:flex;gap:4px;background:#fff;border-radius:8px;padding:2px;box-shadow:0 1px 4px rgba(0,0,0,.08)">
<a href="]] .. luci.dispatcher.build_url("admin/services/devicemanager/status") .. [[" style="padding:2px 10px;border-radius:6px;font-size:12px;color:#888;text-decoration:none">]] .. translate("Status") .. [[</a>
<a href="]] .. luci.dispatcher.build_url("admin/services/devicemanager/settings") .. [[" style="padding:2px 10px;border-radius:6px;font-size:12px;background:#222;color:#fff;text-decoration:none">]] .. translate("Settings") .. [[</a>
</div></div>]]

o = s:option(Flag, "enabled", translate("Enable"),
	translate("Enable or disable the client status monitoring service."))
o.default = "0"
o.rmempty = false

o = s:option(Value, "interval", translate("Refresh Interval (seconds)"),
	translate("How often to scan all clients. Default: 30 seconds."))
o.default = "30"
o.datatype = "and(uinteger,min(5))"
o.rmempty = false

o = s:option(Value, "speed_interval", translate("Speed Refresh Interval (seconds)"),
	translate("How often to refresh the real-time speed column. Default: 2 seconds."))
o.default = "2"
o.datatype = "and(uinteger,min(1))"
o.rmempty = false

o = s:option(ListValue, "lan_iface", translate("LAN Interface"),
	translate("Network interface to scan for clients. Usually br-lan."))
o.widget = "select"

local ifaces = get_interface_list()
for _, iface in ipairs(ifaces) do
	o:value(iface)
end
o.default = "br-lan"

return m
