-- Cross-host discovery and delivery for interactive Pi sessions registered in
-- `pi-inbox`. Runs on the owning Rex server so remote callers reach peers in
-- one `rex -S <host> do dots_peers` / `dots_deliver` round-trip.
local hosts = require("dots.hosts")
local process = require("dots.process")
local sessions = require("dots.sessions")

local M = {}

local DELIVER_SCRIPT = table.concat({
  'const net = require("node:net");',
  "const sock = process.env.PI_INBOX_SOCKET;",
  "const text = process.env.PI_INBOX_TEXT;",
  "const conn = net.connect(sock);",
  'let out = "";',
  'conn.setEncoding("utf8");',
  'conn.setTimeout(4000, () => { conn.destroy(new Error("timed out waiting for peer inbox")); });',
  'conn.on("connect", () => conn.write(JSON.stringify({ type: "deliver", text }) + "\\n"));',
  'conn.on("data", (c) => { out += c; });',
  'conn.on("end", () => { process.stdout.write(out.trim()); });',
  'conn.on("error", (e) => { process.stderr.write(e.message || String(e)); process.exit(1); });',
}, "\n")

---@param getenv? fun(name: string): string?
---@return string?
function M.inbox_dir(getenv)
  local lookup = getenv or os.getenv
  local state = lookup("XDG_STATE_HOME")
  if state and state ~= "" then
    return state .. "/dots/pi-inbox"
  end
  local home = lookup("HOME")
  if not home or home == "" then
    return nil
  end
  return home .. "/.local/state/dots/pi-inbox"
end

---@return table<string, { rexSession?: string, rexWindow?: string }>
function M.block_index()
  local index = {}
  local listed = rex.call("session.list")
  for _, session in ipairs(listed and listed.sessions or {}) do
    local view = sessions.view(session.session_id)
    for _, window in ipairs(view and view.windows or {}) do
      for _, layer in ipairs(window.layers or {}) do
        for _, block in ipairs(layer.blocks or {}) do
          if block.block_id then
            index[block.block_id] = {
              rexSession = session.label,
              rexWindow = window.label,
            }
          end
        end
      end
    end
  end
  return index
end

---@param path string
---@return string?
local function default_read(path)
  local file = io.open(path, "r")
  if not file then
    return nil
  end
  local content = file:read("*a")
  file:close()
  return content
end

---@param raw string
---@return table<integer, boolean>
function M.parse_live_pids(raw)
  local live = {}
  for line in (raw or ""):gmatch("[^\r\n]+") do
    local pid = tonumber(line:match("^%s*(%d+)%s*$"))
    if pid then
      live[pid] = true
    end
  end
  return live
end

---@class dots.PeerEntry
---@field pid integer
---@field sessionId string
---@field sessionName? string
---@field summary? string
---@field repo? string
---@field branch? string
---@field state? string
---@field updatedAt? string
---@field cwd string
---@field rexBlock? string
---@field rexSession? string
---@field rexWindow? string

---@param dir string?
---@param blocks table<string, { rexSession?: string, rexWindow?: string }>
---@param run_cmd? fun(argv: string[], opts?: rex.ExecOpts): (rex.ExecResult?, string?)
---@param read_file? fun(path: string): string?
---@return dots.PeerEntry[]
function M.list_entries(dir, blocks, run_cmd, read_file)
  if not dir or dir == "" then
    return {}
  end
  local exec = run_cmd or process.run
  local read = read_file or default_read
  local listed = exec({ "ls", dir }, { timeout = 3 })
  if not listed or not listed.ok then
    return {}
  end

  local entries = {}
  local pid_args = {}
  for name in listed.stdout:gmatch("[^\r\n]+") do
    local pid_str = name:match("^(%d+)%.json$")
    if pid_str then
      local raw = read(dir .. "/" .. name)
      local decoded = raw and rex.json.decode(raw)
      if
        type(decoded) == "table"
        and type(decoded.pid) == "number"
        and type(decoded.cwd) == "string"
      then
        entries[#entries + 1] = decoded
        pid_args[#pid_args + 1] = tostring(decoded.pid)
      end
    end
  end
  if #entries == 0 then
    return {}
  end

  local ps = exec({ "ps", "-o", "pid=", "-p", table.concat(pid_args, ",") }, { timeout = 3 })
  local live = ps and M.parse_live_pids(ps.stdout) or {}

  local peers = {}
  for _, entry in ipairs(entries) do
    if live[entry.pid] then
      local loc = entry.rexBlock and blocks[entry.rexBlock] or nil
      peers[#peers + 1] = {
        pid = entry.pid,
        sessionId = entry.sessionId,
        sessionName = entry.sessionName,
        summary = entry.summary,
        repo = entry.repo,
        branch = entry.branch,
        state = entry.state,
        updatedAt = entry.updatedAt,
        cwd = entry.cwd,
        rexBlock = entry.rexBlock,
        rexSession = loc and loc.rexSession or nil,
        rexWindow = loc and loc.rexWindow or nil,
      }
    end
  end
  table.sort(peers, function(a, b)
    return a.pid < b.pid
  end)
  return peers
end

---@param dir string?
---@param pid integer
---@param text string
---@param run_cmd? fun(argv: string[], opts?: rex.ExecOpts): (rex.ExecResult?, string?)
---@return { ok: boolean, state?: string, error?: string }
function M.deliver(dir, pid, text, run_cmd)
  if not dir or dir == "" then
    return { ok = false, error = "peer inbox directory is unavailable" }
  end
  if type(pid) ~= "number" or pid <= 0 or math.floor(pid) ~= pid then
    return { ok = false, error = "pid must be a positive integer" }
  end
  if type(text) ~= "string" or text:match("^%s*$") then
    return { ok = false, error = "message text is empty" }
  end
  local exec = run_cmd or process.run
  local sock = dir .. "/" .. tostring(pid) .. ".sock"
  local res, err = exec({ "node", "-e", DELIVER_SCRIPT }, {
    timeout = 5,
    env = {
      PI_INBOX_SOCKET = sock,
      PI_INBOX_TEXT = text,
    },
  })
  if not res then
    return { ok = false, error = tostring(err) }
  end
  if not res.ok then
    local msg = (res.stderr or ""):match("^%s*(.-)%s*$")
    return { ok = false, error = msg ~= "" and msg or "delivery failed" }
  end
  local decoded = rex.json.decode(res.stdout or "")
  if type(decoded) ~= "table" or type(decoded.ok) ~= "boolean" then
    return { ok = false, error = "invalid reply from peer inbox" }
  end
  return decoded
end

function M.install()
  rex.action({
    name = "dots_peers",
    title = "List Pi Peers",
    description = "List live interactive Pi sessions registered on this host",
    category = "Agents",
    args = {},
    run = function(ctx, args)
      local forwarded, result = hosts.forward(ctx, "dots_peers", args)
      if forwarded then
        return result
      end
      local host = hosts.current()
      local blocks = M.block_index()
      return {
        host = host,
        peers = M.list_entries(M.inbox_dir(), blocks),
      }
    end,
  })

  rex.action({
    name = "dots_deliver",
    title = "Deliver Message to Pi Peer",
    description = "Send a message to a live interactive Pi session on this host",
    category = "Agents",
    args = { pid = "integer", text = "string" },
    run = function(ctx, args)
      local forwarded, result = hosts.forward(ctx, "dots_deliver", args)
      if forwarded then
        return result
      end
      return M.deliver(M.inbox_dir(), args.pid, args.text)
    end,
  })
end

return M
