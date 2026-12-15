export * from './rectangle';
export * from './circle';
export * from './svgPath';
export * from './diamond';
export * from './triangle';
export * from './pentagon';
export * from './pentagram';
export * from './hexagon';
export * from './arrow';
export * from './message';
export * from './cloud';
export * from './file';
export * from './cube';
export * from './people';
export * from './line';
export * from './iframe';
export * from './video';
export * from './form';
export * from './sceneContainer';
export * from './htmlDom';
export * from './sector';
export * from './chord';
export * from './polygon';
export * from './octagon';
export * from './trapezoid';
export * from './crosse';
export * from './rightTriangle';
export * from './parallelogram';
export * from './frostedGlass';
export * from './vector';

import { rectangle, square } from './rectangle';
import { circle } from './circle';
import { svgPath } from './svgPath';
import { diamond } from './diamond';
import { triangle, triangleAnchors } from './triangle';
import { pentagon, pentagonAnchors } from './pentagon';
import { pentagram, pentagramAnchors } from './pentagram';
import { hexagon } from './hexagon';
import { leftArrow, rightArrow, twowayArrow } from './arrow';
import { message } from './message';
import { cloud } from './cloud';
import { file } from './file';
// import { cube } from './cube';
import { people } from './people';
import { line } from './line';
import { iframe } from './iframe';
import { video } from './video';
import { gif } from './gif';
import { mindNode, mindNodeAnchors } from './mindNode';
import { mindLine, mindLineAnchors } from './mindLine';
import { form } from './form';
import { sceneContainer } from './sceneContainer';
import { htmlDom } from './htmlDom';
import { sector } from './sector';
import { chord } from './chord';
import { polygon } from './polygon';
import { octagon } from './octagon';
import { trapezoid, trapezoidAnchors } from './trapezoid';
import { crosse } from './crosse';
import { rightTriangle, rightTriangleAnchors } from './rightTriangle';
import { parallelogram, parallelogramAnchors } from './parallelogram';
import { frostedGlassDom } from './frostedGlass';

export function commonPens() {
  return {
    rectangle,
    square,
    circle,
    htmlDom,
    svgPath,
    diamond,
    triangle,
    pentagon,
    pentagram,
    hexagon,
    leftArrow,
    rightArrow,
    twowayArrow,
    message,
    cloud,
    file,
    people,
    line,
    iframe,
    video,
    gif,
    mindNode,
    mindLine,
    mindNode2: rectangle,
    form,
    combine: rectangle,
    sceneContainer,
    sector,
    chord,
    polygon,
    octagon,
    trapezoid,
    crosse,
    rightTriangle,
    parallelogram,
    frostedGlassDom,
  };
}

export function commonAnchors() {
  return {
    triangle: triangleAnchors,
    pentagon: pentagonAnchors,
    pentagram: pentagramAnchors,
    mindNode: mindNodeAnchors,
    mindLine: mindLineAnchors,
    rightTriangle: rightTriangleAnchors,
    trapezoid: trapezoidAnchors,
    parallelogram: parallelogramAnchors,
  };
}
export * from './dynamicComponent';
