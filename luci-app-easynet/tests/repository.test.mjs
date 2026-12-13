// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { isIPv4 } from 'node:net';

const read = path => readFileSync(path, 'utf8');
const name = 'luci-app-easynet';
const view = read('root/www/luci-static/resources/view/easynet/main.js');

test('LuCI view parses and the menu resolves to the plugin ACL', () => {
    // LuCI loads views as function bodies. Do not execute the view here.
    new Function(view);
    const menu = JSON.parse(read('root/usr/share/luci/menu.d/' + name + '.json'));
    const item = menu['admin/services/easynet'];
    assert.equal(item.action.path, 'easynet/main');
    assert.deepEqual(item.depends.acl, [name]);
});

test('RPC exposure and ACL agree, including credential operations', () => {
    const acl = JSON.parse(read('root/usr/share/rpcd/acl.d/' + name + '.json'))[name];
    const rpc = read('root/usr/share/rpcd/ucode/easynet');
    const methods = [...rpc.matchAll(/^\s+(\w+):\{(?:args:.*?,)?call:function/gm)].map(m => m[1]);
    const allowed = [...acl.read.ubus.easynet, ...acl.write.ubus.easynet];
    assert.deepEqual(methods.sort(), allowed.sort());
    assert.deepEqual(acl.read.ubus.easynet.sort(), ['get', 'status', 'validate']);
    for (const method of ['issue', 'retire', 'sharedprofile', 'inventory']) {
        assert.ok(acl.write.ubus.easynet.includes(method), method);
    }
});

test('factory settings ship disabled, with secure handshakes and no site identity', () => {
    const config = read('root/etc/config/easynet');
    const options = Object.fromEntries([...config.matchAll(/option (\w+) '([^']*)'/g)]
        .map(m => [m[1], m[2]]));
    assert.equal(options.enabled, '0');
    assert.equal(options.secure, '1');
    assert.equal(options.endpoint, '');
    assert.equal(options.lan, '');
    assert.doesNotMatch(config, /secret|private|public_key|config branch/i);
});

test('recorded lab matrix covers every directed pair with the expected source', () => {
    const [, ...rows] = read('tests/matrix.csv').trim().split(/\r?\n/);
    const endpoints = new Set(), pairs = new Set();
    for (const row of rows) {
        const [from, to, bytes, sent, received, tcp, observed, integrity, result] = row.split(',');
        assert.ok(isIPv4(from) && isIPv4(to));
        assert.notEqual(from, to);
        assert.deepEqual([bytes, sent, received, tcp, observed, integrity, result],
            ['1320', '10', '10', '32768', from, 'PASS', 'PASS'], row);
        endpoints.add(from);
        endpoints.add(to);
        pairs.add(from + '>' + to);
    }
    assert.equal(endpoints.size, 11);
    assert.equal(pairs.size, endpoints.size * (endpoints.size - 1));
    assert.equal(rows.length, pairs.size);
});

test('local Markdown links and screenshots resolve inside the repository', () => {
    const files = [...readdirSync('.'), ...readdirSync('docs').map(f => 'docs/' + f)];
    for (const file of files.filter(f => f.endsWith('.md'))) {
        for (const match of read(file).matchAll(/\]\(([^)\s]+)\)|\bsrc="([^"]+)"/g)) {
            const link = match[1] ?? match[2];
            if (/^https:\/\//.test(link) || link.startsWith('#')) continue;
            const target = resolve(dirname(file), link.split('#')[0]);
            assert.ok(!relative('.', target).startsWith('..') && existsSync(target), file + ' → ' + link);
        }
    }
});
