-- GameCraft Lua Library: export_sheet.lua
-- Params: input=<path.aseprite>, sheet=<path.png>, data=<path.json>, columns=<optional>
local p = app.params or {}
local input = p["input"]
local sheet = p["sheet"]
local data = p["data"] or ""
local columns = tonumber(p["columns"]) or 0

if not input or input == "" or not sheet or sheet == "" then
  error("export_sheet.lua requires input and sheet params")
end

local spr = app.open(input)
if not spr then
  error("Failed to open sprite: " .. input)
end

local opts = {
  ui = false,
  type = columns > 0 and SpriteSheetType.ROWS or SpriteSheetType.HORIZONTAL,
  columns = columns,
  textureFilename = sheet,
  listLayers = true,
  listTags = true,
  listSlices = true
}
if data ~= "" then
  opts.dataFilename = data
  opts.dataFormat = SpriteSheetDataFormat.JSON_ARRAY
end

app.command.ExportSpriteSheet(opts)
print("GAMECRAFT_ASEPRITE_JSON:{\"ok\":true,\"frameW\":" .. spr.width .. ",\"frameH\":" .. spr.height .. ",\"frames\":" .. #spr.frames .. "}")
