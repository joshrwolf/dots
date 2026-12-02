local expect = require("tests.expect")
local fake_rex = require("tests.fake_rex")
local hosts = require("dots.hosts")
local peers = require("dots.peers")

return {
  ["inbox_dir prefers XDG_STATE_HOME over HOME"] = function()
    expect.equal(
      peers.inbox_dir(function(k)
        return ({ XDG_STATE_HOME = "/state", HOME = "/home/me" })[k]
      end),
      "/state/dots/pi-inbox"
    )
    expect.equal(
      peers.inbox_dir(function(k)
        return ({ HOME = "/home/me" })[k]
      end),
      "/home/me/.local/state/dots/pi-inbox"
    )
    expect.equal(
      peers.inbox_dir(function()
        return nil
      end),
      nil
    )
  end,

  ["list_entries filters dead pids and joins Rex session and window labels"] = function()
    local files = {
      ["/state/dots/pi-inbox/101.json"] = rex.json.encode({
        pid = 101,
        sessionId = "s-1",
        sessionName = "auth-retry",
        summary = "Fixing backoff jitter.",
        repo = "mono",
        branch = "fix-auth",
        state = "idle",
        updatedAt = "2026-12-02T16:00:00Z",
        cwd = "/dev/mono",
        rexBlock = "block:b1",
      }),
      ["/state/dots/pi-inbox/202.json"] = rex.json.encode({
        pid = 202,
        sessionId = "s-dead",
        cwd = "/dev/old",
      }),
    }
    local result = peers.list_entries(
      "/state/dots/pi-inbox",
      { ["block:b1"] = { rexSession = "work", rexWindow = "auth-retry" } },
      function(argv)
        if argv[1] == "ls" then
          return { ok = true, stdout = "101.json\n101.sock\n202.json\n", stderr = "" }
        end
        if argv[1] == "ps" then
          return { ok = true, stdout = "  101\n", stderr = "" }
        end
        return { ok = false, stdout = "", stderr = "unexpected" }
      end,
      function(path)
        return files[path]
      end
    )
    expect.equal(result, {
      {
        pid = 101,
        sessionId = "s-1",
        sessionName = "auth-retry",
        summary = "Fixing backoff jitter.",
        repo = "mono",
        branch = "fix-auth",
        state = "idle",
        updatedAt = "2026-12-02T16:00:00Z",
        cwd = "/dev/mono",
        rexBlock = "block:b1",
        rexSession = "work",
        rexWindow = "auth-retry",
      },
    })
  end,

  ["deliver validates input and parses peer inbox ack"] = function()
    local bad = peers.deliver("/state/dots/pi-inbox", 0, "hi")
    expect.equal(bad.ok, false)

    local empty = peers.deliver("/state/dots/pi-inbox", 101, "   ")
    expect.equal(empty.ok, false)

    local seen_env
    local ack = peers.deliver("/state/dots/pi-inbox", 101, "hello peer", function(argv, opts)
      expect.equal(argv[1], "node")
      seen_env = opts and opts.env
      return { ok = true, stdout = '{"ok":true,"state":"queued"}', stderr = "" }
    end)
    expect.equal(ack, { ok = true, state = "queued" })
    expect.equal(seen_env, {
      PI_INBOX_SOCKET = "/state/dots/pi-inbox/101.sock",
      PI_INBOX_TEXT = "hello peer",
    })
  end,

  ["dots_peers and dots_deliver actions forward remote contexts"] = function(t)
    fake_rex.install(t, { sessions = {} })
    t.stub(hosts, "forward", function(ctx, action, args)
      if ctx.server then
        return true, { forwarded = action, args = args }
      end
      return false
    end)
    local actions = fake_rex.registered(t, peers)
    expect.equal(actions.dots_peers.run({ server = "linux-pet" }, {}), {
      forwarded = "dots_peers",
      args = {},
    })
    expect.equal(actions.dots_deliver.run({ server = "linux-pet" }, { pid = 42, text = "hi" }), {
      forwarded = "dots_deliver",
      args = { pid = 42, text = "hi" },
    })
  end,
}
