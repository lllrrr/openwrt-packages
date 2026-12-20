f = SimpleForm("vnt1")
f.reset = false
f.submit = false
f:append(Template("vnt1/vnt-cli_log"))
return f
