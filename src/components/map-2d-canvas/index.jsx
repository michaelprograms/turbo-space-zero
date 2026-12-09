// src/components/map-2d-canvas/index.jsx
import { memo, useRef, useState, useEffect, useCallback } from 'react';
import Konva from 'konva';
import { Stage, Layer, Rect, Line, Group, Text } from 'react-konva';

// On-screen canvases render at 1x instead of retina 2x: halves canvas pixels
// (big repaint win on large maps), slightly softer. Export overrides this by
// passing pixelRatio:2 to toDataURL, so exported PNGs stay sharp.
Konva.pixelRatio = 1;
import { getRoomRectSize, getRoomOffset, getExitLineReach, resolveExitColor, getUpArrowPoints, getDownArrowPoints, pointerToCell } from './geometry.js';
import { CanvasScrollArea, CanvasSpacer, StagePin } from './style.js';
import { EXIT_DIRECTIONS, EMPTY_SET } from '../map-view/utils';
import { ROOM_DEFAULTS, EXIT_ARROW_COLORS } from '../../constants/room';

// Extra ring of cells rendered beyond the viewport so exit stubs poking into
// neighbors (and ghosts) don't pop in/out at the scroll edge.
const OVERSCAN = 2;

// ponytail: chunk size hardcoded; make it a per-map setting if non-10 grids ever happen
const CHUNK = 10;

// tint=null → use per-exit color; tint=string → override all exit lines with that color (ghost mode)
const renderExitLines = (room, roomSize, cellSize, center, tint) => {
  const reach = getExitLineReach(roomSize, cellSize);
  return EXIT_DIRECTIONS.flatMap((dir) => {
    if (!room?.exits?.[dir.key]) return [];
    return (
      <Line
        key={dir.key}
        points={[center, center, center + dir.dx * reach, center + dir.dy * reach]}
        stroke={tint ?? resolveExitColor(room, dir.key)}
        strokeWidth={4}
        lineCap="round"
        listening={false}
      />
    );
  });
};

// ── Memoized scene pieces ────────────────────────────────────────────────────
// Every focus move, selection change and scroll tick re-renders Map2DCanvas. The
// pieces below are memoized so those renders reconcile nothing unless the data a
// piece draws really changed: edits keep the identity of untouched room objects
// (grids are copied shallowly), so one edit re-renders one RoomNode.

const RoomNode = memo(function RoomNode({ room, x, y, cellSize, showLabels, labelColor }) {
  const center = cellSize / 2;
  const fillColor = room.fillColor ?? ROOM_DEFAULTS.fillColor;
  const borderColor = room.borderColor ?? ROOM_DEFAULTS.borderColor;
  const borderWidth = room.borderWidth ?? ROOM_DEFAULTS.borderWidth;
  const borderRadius = room.borderRadius ?? ROOM_DEFAULTS.borderRadius;
  const roomSize = room.roomSize ?? ROOM_DEFAULTS.roomSize;
  const konvaRectSize = getRoomRectSize(roomSize, borderWidth);
  const roomOffset = getRoomOffset(cellSize, roomSize, borderWidth);

  return (
    <Group x={x * cellSize} y={y * cellSize} listening={false}>
      {renderExitLines(room, roomSize, cellSize, center, null)}

      {room.enabled ? (
        <Rect
          x={roomOffset} y={roomOffset}
          width={konvaRectSize} height={konvaRectSize}
          fill={fillColor} stroke={borderColor}
          strokeWidth={borderWidth} cornerRadius={konvaRectSize * borderRadius / 100}
          listening={false}
        />
      ) : null}

      {room.exits?.up ? (
        <Line
          points={getUpArrowPoints(roomSize, cellSize, center)}
          closed={true} fill={EXIT_ARROW_COLORS.up} stroke={EXIT_ARROW_COLORS.up} strokeWidth={0} listening={false}
        />
      ) : null}

      {room.exits?.down ? (
        <Line
          points={getDownArrowPoints(roomSize, cellSize, center)}
          closed={true} fill={EXIT_ARROW_COLORS.down} stroke={EXIT_ARROW_COLORS.down} strokeWidth={0} listening={false}
        />
      ) : null}

      {showLabels && room.text ? (
        <Text
          x={0} y={0} width={cellSize} height={cellSize}
          text={room.text} align="center" verticalAlign="middle"
          fontSize={Math.max(8, Math.floor(cellSize * 0.25))}
          fill={labelColor}
          ellipsis={true} wrap="none" listening={false}
        />
      ) : null}
    </Group>
  );
});

// Rooms within the visible range only.
const Rooms = memo(function Rooms({ data, x0, x1, y0, y1, cellSize, showLabels, labelColor }) {
  const nodes = [];
  for (let x = x0; x <= x1; x += 1) {
    const col = data[x];
    if (!col) continue;
    for (let y = y0; y <= y1; y += 1) {
      const room = col[y];
      if (!room?.enabled && !room?.exits && !room?.text) continue;
      nodes.push(
        <RoomNode key={`${x}-${y}`} room={room} x={x} y={y}
          cellSize={cellSize} showLabels={showLabels} labelColor={labelColor} />
      );
    }
  }
  return nodes;
});

const GhostNode = memo(function GhostNode({ room, x, y, cellSize, tint }) {
  const roomSize = room.roomSize ?? ROOM_DEFAULTS.roomSize;
  const borderWidth = room.borderWidth ?? ROOM_DEFAULTS.borderWidth;
  const konvaRectSize = getRoomRectSize(roomSize, borderWidth);
  const cornerRadius = konvaRectSize * (room.borderRadius ?? ROOM_DEFAULTS.borderRadius) / 100;
  // Ghosts are one flat tint, so fill + same-color stroke is drawn as a single
  // fill-only rect covering the stroke's outer edge. Same pixels, but a
  // translucent fill+stroke shape makes Konva composite it through a
  // stage-sized buffer canvas, once per ghost room per redraw.
  const outerOffset = (cellSize - roomSize) / 2;
  return (
    <Group x={x * cellSize} y={y * cellSize} listening={false}>
      {renderExitLines(room, roomSize, cellSize, cellSize / 2, tint)}
      {room.enabled ? (
        <Rect
          x={outerOffset} y={outerOffset}
          width={roomSize} height={roomSize}
          fill={tint}
          cornerRadius={cornerRadius > 0 ? cornerRadius + borderWidth / 2 : 0}
          listening={false}
        />
      ) : null}
    </Group>
  );
});

const GhostRooms = memo(function GhostRooms({ data, tint, x0, x1, y0, y1, cellSize }) {
  if (!data || data.length === 0) return null;
  const nodes = [];
  for (let x = x0; x <= x1; x += 1) {
    const col = data[x];
    if (!col) continue;
    for (let y = y0; y <= y1; y += 1) {
      const room = col[y];
      // Skip empty cells ({} in a dense grid) — else 10k+ empty Groups per ghost.
      if (!room?.enabled && !room?.exits) continue;
      nodes.push(<GhostNode key={`g-${x}-${y}`} room={room} x={x} y={y} cellSize={cellSize} tint={tint} />);
    }
  }
  return nodes;
});

// Full-cell background tint (land/water etc.) for cells that carry `bg`.
const Terrain = memo(function Terrain({ data, x0, x1, y0, y1, cellSize }) {
  const nodes = [];
  for (let x = x0; x <= x1; x += 1) {
    const col = data[x];
    if (!col) continue;
    for (let y = y0; y <= y1; y += 1) {
      const bg = col[y]?.bg;
      if (!bg) continue;
      nodes.push(
        <Rect key={`bg-${x}-${y}`} x={x * cellSize} y={y * cellSize}
          width={cellSize} height={cellSize} fill={bg} listening={false} />
      );
    }
  }
  return nodes;
});

// Draws normal grid lines when showGrid, and recolored chunk-boundary lines
// when showChunks — either toggle alone is enough to render.
const GridLines = memo(function GridLines({ x0, x1, y0, y1, cellSize, showGrid, showChunks, gridStroke, chunkStroke }) {
  if (!showGrid && !showChunks) return null;
  const top = y0 * cellSize;
  const bottom = (y1 + 1) * cellSize;
  const left = x0 * cellSize;
  const right = (x1 + 1) * cellSize;
  const lines = [];
  for (let x = x0; x <= x1 + 1; x += 1) {
    const isChunk = showChunks && x % CHUNK === 0;
    if (!showGrid && !isChunk) continue;
    lines.push(
      <Line key={`gx-${x}`} points={[x * cellSize, top, x * cellSize, bottom]}
        stroke={isChunk ? chunkStroke : gridStroke} strokeWidth={isChunk && showGrid ? 3 : 1} listening={false} />
    );
  }
  for (let y = y0; y <= y1 + 1; y += 1) {
    const isChunk = showChunks && y % CHUNK === 0;
    if (!showGrid && !isChunk) continue;
    lines.push(
      <Line key={`gy-${y}`} points={[left, y * cellSize, right, y * cellSize]}
        stroke={isChunk ? chunkStroke : gridStroke} strokeWidth={isChunk && showGrid ? 3 : 1} listening={false} />
    );
  }
  return lines;
});

// Coordinate label at each visible chunk's top-left cell — auto-derived, so it
// can't drift across layers the way manual room labels do.
const ChunkLabels = memo(function ChunkLabels({ x0, x1, y0, y1, cellSize, color }) {
  const labels = [];
  const bx0 = Math.floor(x0 / CHUNK) * CHUNK;
  const by0 = Math.floor(y0 / CHUNK) * CHUNK;
  for (let x = bx0; x <= x1; x += CHUNK) {
    for (let y = by0; y <= y1; y += CHUNK) {
      labels.push(
        <Text key={`cl-${x}-${y}`} x={x * cellSize + 2} y={y * cellSize + 2}
          text={`${x},${y}`} fontSize={Math.max(8, Math.floor(cellSize * 0.22))}
          fill={color} listening={false} />
      );
    }
  }
  return labels;
});

// Focus + selected cells, clipped to the visible range.
const Highlights = memo(function Highlights({ selectedCells, focusX, focusY, x0, x1, y0, y1, cellSize, focusColor, selectionColor }) {
  const nodes = [];
  const inView = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const push = (x, y, fill) => nodes.push(
    <Rect key={`hl-${x},${y}`} x={x * cellSize} y={y * cellSize}
      width={cellSize} height={cellSize} listening={false} fill={fill} />
  );
  const isFocus = (x, y) => x === focusX && y === focusY;
  // Walk whichever is smaller: the selection or the visible cells.
  if (selectedCells.size > (x1 - x0 + 1) * (y1 - y0 + 1)) {
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        if (!isFocus(x, y) && selectedCells.has(`${x},${y}`)) push(x, y, selectionColor);
      }
    }
  } else {
    for (const key of selectedCells) {
      const [x, y] = key.split(',').map(Number);
      if (inView(x, y) && !isFocus(x, y)) push(x, y, selectionColor);
    }
  }
  if (inView(focusX, focusY)) push(focusX, focusY, focusColor);
  return nodes;
});

function Map2DCanvas(props) {
  const {
    layers = [],
    focusLayer = 0,
    focusX = 0,
    focusY = 0,
    onCellClick,
    stageRef,
    scrollRef,
    cellSize = 40,
    showGrid = true,
    showChunks = false,
    showLabels = true,
    theme = {},
    selectedCells = EMPTY_SET,
    layerIndex,
    disableGhosts = false,
  } = { ...props };

  const effectiveLayerIndex = layerIndex ?? focusLayer;
  const mapData = layers[effectiveLayerIndex]?.data ?? [];
  const ghostBelow = (!disableGhosts && effectiveLayerIndex > 0)
    ? (layers[effectiveLayerIndex - 1]?.data ?? null)
    : null;
  const ghostAbove = (!disableGhosts && effectiveLayerIndex < layers.length - 1)
    ? (layers[effectiveLayerIndex + 1]?.data ?? null)
    : null;

  const width = mapData.length;
  const height = mapData?.[0]?.length || 0;
  const stageWidth = width * cellSize;
  const stageHeight = height * cellSize;
  const ghostOffset = Math.round(cellSize * 0.4);

  // ── Viewport virtualization ────────────────────────────────────────────────
  // The scroll container owns the full-map-sized spacer (native scrollbars); the
  // Konva stage is only viewport-sized and follows scroll via a Layer offset, so
  // the canvas never exceeds ~viewport pixels regardless of map size.
  const containerRef = useRef(null);
  const setScrollEl = useCallback((el) => {
    containerRef.current = el;
    if (typeof scrollRef === 'function') scrollRef(el);
    else if (scrollRef) scrollRef.current = el;
  }, [scrollRef]);

  const [scroll, setScroll] = useState({ left: 0, top: 0 });
  const [viewport, setViewport] = useState({ w: 1200, h: 800 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setViewport({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const handleScroll = (e) => {
    setScroll({ left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop });
  };

  // Right-click drag to pan: adjust the native scroll offset while dragging.
  const panRef = useRef(null);
  const handleMouseDown = (e) => {
    if (e.button !== 2) return; // right button only
    const el = containerRef.current;
    if (!el) return;
    panRef.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    const move = (ev) => {
      el.scrollLeft = panRef.current.left - (ev.clientX - panRef.current.x);
      el.scrollTop = panRef.current.top - (ev.clientY - panRef.current.y);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const vpW = Math.max(viewport.w, cellSize * 5);
  const vpH = Math.max(viewport.h, cellSize * 5);

  // Breathing room around the map so it isn't flush against the scroll edges.
  const GUTTER = cellSize;
  // Map-space coordinate at the viewport's top-left (map origin sits at GUTTER).
  const viewLeft = scroll.left - GUTTER;
  const viewTop = scroll.top - GUTTER;

  // Visible cell range (clamped to the grid), padded by OVERSCAN.
  const x0 = Math.max(0, Math.floor(viewLeft / cellSize) - OVERSCAN);
  const x1 = Math.min(width - 1, Math.floor((viewLeft + vpW) / cellSize) + OVERSCAN);
  const y0 = Math.max(0, Math.floor(viewTop / cellSize) - OVERSCAN);
  const y1 = Math.min(height - 1, Math.floor((viewTop + vpH) / cellSize) + OVERSCAN);

  // All scene pieces draw in absolute map coords; each Layer's offset maps them
  // into the viewport. Range props only change when scrolling crosses a cell edge.
  const range = { x0, x1, y0, y1, cellSize };
  const hasCells = width > 0 && height > 0;
  const layerX = GUTTER - scroll.left;
  const layerY = GUTTER - scroll.top;

  // Single click target covering the viewport; pointer→cell adds the scroll offset.
  const handleStageClick = (e) => {
    const stage = e.target.getStage();
    const pos = stage?.getPointerPosition();
    if (!pos) return;
    const cell = pointerToCell(pos.x + viewLeft, pos.y + viewTop, cellSize, width, height);
    if (!cell) return;
    onCellClick?.(cell.x, cell.y, { shiftKey: e.evt.shiftKey, ctrlKey: e.evt.ctrlKey, altKey: e.evt.altKey });
  };

  return (
    <CanvasScrollArea
      ref={setScrollEl}
      onScroll={handleScroll}
      onMouseDown={handleMouseDown}
      onContextMenu={(e) => e.preventDefault()}
      $background={theme?.canvasOutOfBounds}
    >
      <CanvasSpacer
        $w={Math.max(stageWidth, cellSize * 5) + GUTTER * 2}
        $h={Math.max(stageHeight, cellSize * 5) + GUTTER * 2}
      >
        <StagePin>
          {/* Three canvases, so a redraw only repaints what changed: moving the
              focus or selection repaints just the (nearly empty) highlight layer,
              not every room, ghost, grid line and label in view. */}
          <Stage ref={stageRef} width={vpW} height={vpH}>
            {/* Backdrop: background, terrain tint, ghosts of adjacent layers */}
            <Layer x={layerX} y={layerY} listening={false}>
              <Rect
                x={0} y={0}
                width={Math.max(stageWidth, cellSize * 5)}
                height={Math.max(stageHeight, cellSize * 5)}
                fill={theme?.canvasBackground || '#ffffff'}
                listening={false}
              />

              <Terrain data={mapData} {...range} />

              {ghostBelow && (
                <Group x={-ghostOffset} y={ghostOffset} opacity={0.25} listening={false}>
                  <GhostRooms data={ghostBelow} tint="#3060c0" {...range} />
                </Group>
              )}

              {ghostAbove && (
                <Group x={ghostOffset} y={-ghostOffset} opacity={0.25} listening={false}>
                  <GhostRooms data={ghostAbove} tint="#30a060" {...range} />
                </Group>
              )}
            </Layer>

            {/* Highlights sit above the backdrop, beneath grid + rooms */}
            <Layer x={layerX} y={layerY} listening={false}>
              <Highlights
                selectedCells={selectedCells} focusX={focusX} focusY={focusY} {...range}
                focusColor={theme?.focusHighlight || '#D4E8F5'}
                selectionColor={theme?.selectionHighlight || '#B8D8F0'}
              />
            </Layer>

            <Layer x={layerX} y={layerY}>
              {hasCells && (
                <GridLines {...range} showGrid={showGrid} showChunks={showChunks}
                  gridStroke={theme?.gridStroke || '#E1E8ED'}
                  chunkStroke={theme?.chunkStroke || '#9aa5b1'} />
              )}

              {/* Border framing the map area */}
              {hasCells && (
                <Rect
                  x={0} y={0}
                  width={stageWidth} height={stageHeight}
                  stroke={theme?.canvasBorder || '#9aa5b1'}
                  strokeWidth={2}
                  listening={false}
                />
              )}

              <Rooms data={mapData} {...range} showLabels={showLabels}
                labelColor={theme?.labelText || '#222222'} />

              {/* Chunk coordinate labels sit above rooms so corner rooms can't hide them */}
              {showChunks && hasCells && (
                <ChunkLabels {...range} color={theme?.chunkLabel || '#7a8591'} />
              )}

              {/* Click target on top; covers the visible viewport (incl. gutter) */}
              <Rect
                x={viewLeft} y={viewTop}
                width={vpW} height={vpH}
                fill="transparent"
                onClick={handleStageClick}
              />
            </Layer>
          </Stage>
        </StagePin>
      </CanvasSpacer>
    </CanvasScrollArea>
  );
}

export default Map2DCanvas;
