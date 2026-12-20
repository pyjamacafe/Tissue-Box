import React from 'react';

export type IconName =
  | 'pen'
  | 'sharpie'
  | 'highlighter'
  | 'fill'
  | 'shape'
  | 'text'
  | 'eraser'
  | 'pointer'
  | 'select'
  | 'cut'
  | 'bringToFront'
  | 'sendToBack'
  | 'rectShape'
  | 'ellipseShape'
  | 'triangleShape'
  | 'diamondShape'
  | 'lineShape'
  | 'arrowShape'
  | 'connectorStraight'
  | 'connectorCurved'
  | 'connectorElbow'
  | 'capNone'
  | 'capArrow'
  | 'capFilledArrow'
  | 'capDot'
  | 'capDiamond'
  | 'swapDirection'
  | 'dashSolid'
  | 'dashDashed'
  | 'dashDotted'
  | 'shapeLabel'
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strikethrough'
  | 'code'
  | 'superscript'
  | 'subscript'
  | 'imageBorder'
  | 'blurEdges'
  | 'caption'
  | 'shapeFillOn'
  | 'shapeFillOff'
  | 'scenes'
  | 'home'
  | 'undo'
  | 'redo'
  | 'trash'
  | 'copy'
  | 'paste'
  | 'duplicate'
  | 'image'
  | 'center'
  | 'fit'
  | 'moon'
  | 'sun'
  | 'warmPaper'
  | 'rename'
  | 'handTap'
  | 'pencilOnly'
  | 'saveWB'
  | 'exportPNG'
  | 'exportJPEG'
  | 'exportPDF'
  | 'importPDF'
  | 'pages'
  | 'scrollContinuous'
  | 'scrollHorizontal'
  | 'scrollSingle'
  | 'openFile'
  | 'help'
  | 'about'
  | 'more'
  | 'chevronLeft'
  | 'chevronRight'
  | 'plus'
  | 'minus'
  | 'grid'
  | 'dots'
  | 'ruled'
  | 'plain'
  | 'clock'
  | 'folder'
  | 'pin'
  | 'pinSlash'
  | 'search'
  | 'book'
  | 'list'
  | 'thumbnails'
  | 'sort'
  | 'lock'
  | 'wand'
  | 'eyedropper'
  | 'sparkles'
  | 'arrowsH'
  | 'arrowsV'
  | 'playRect'
  | 'replace'
  | 'blend'
  | 'circleFull'
  | 'circleDotted'
  | 'layers'
  | 'sliders'
  | 'dock'
  | 'rotateReset'
  | 'rotateCw'
  | 'palette'
  | 'zoomIn'
  | 'zoomOut'
  | 'restore'
  | 'close'
  | 'check'
  | 'arrowUp'
  | 'arrowDown'
  | 'externalLink'
  | 'settings'
  | 'upload'
  | 'download'
  | 'themeSystem'
  | 'sidebarLeft'
  | 'chevronDown'
  | 'chevronUp'
  | 'returnBack'
  | 'returnForward'
  | 'lockOpen'
  | 'scribble'
  | 'scrollTwoPage'
  | 'printer'
  | 'bookmark'
  | 'bookmarkFilled'
  | 'eye'
  | 'markdown'
  | 'splitView'
  | 'editDoc'
  | 'typography'
  | 'refresh'
  | 'link'
  | 'quote'
  | 'table'
  | 'taskList'
  | 'mathSigma'
  | 'diagram'
  | 'htmlDoc';

interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
}

export const Icon: React.FC<IconProps> = ({ name, size = 18, className }) => {
  const common: React.SVGProps<SVGSVGElement> = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.85,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    className,
    'aria-hidden': true,
  };

  switch (name) {
    case 'pen':
      // pencil.tip silhouette
      return (
        <svg {...common}>
          <path d="M12 3L7.5 13.5V20.5H16.5V13.5L12 3Z" />
          <path d="M7.5 13.5H16.5" />
          <path d="M10.2 7.2H13.8" />
        </svg>
      );
    case 'sharpie':
      // bold felt-tip marker silhouette
      return (
        <svg {...common}>
          <path d="M10 3.5H14L15 9.5H9L10 3.5Z" fill="currentColor" stroke="none" />
          <path d="M10 3.5H14L15 9.5H9L10 3.5Z" />
          <path d="M7.5 9.5H16.5L17.2 20.5H6.8L7.5 9.5Z" />
          <path d="M7.3 14H16.7" />
        </svg>
      );
    case 'highlighter':
      // chisel-tip highlighter silhouette with translucent highlight bar
      return (
        <svg {...common}>
          <path d="M9.5 4L14.5 6.5V11H9.5V4Z" />
          <path d="M7.5 11H16.5L17.5 19.5H6.5L7.5 11Z" />
          <path d="M5 21.5H19" strokeWidth={2.4} opacity={0.55} />
        </svg>
      );
    case 'cut':
      // scissors silhouette
      return (
        <svg {...common}>
          <circle cx="6.5" cy="6.5" r="2.75" />
          <circle cx="6.5" cy="17.5" r="2.75" />
          <path d="M8.7 8.4L19.5 17.5" />
          <path d="M8.7 15.6L19.5 6.5" />
        </svg>
      );
    case 'bringToFront':
      // overlapping squares with top-left square solid in front
      return (
        <svg {...common}>
          <rect x="9.5" y="9.5" width="10.5" height="10.5" rx="1.8" opacity={0.55} />
          <rect x="4" y="4" width="10.5" height="10.5" rx="1.8" fill="currentColor" />
        </svg>
      );
    case 'sendToBack':
      // overlapping squares with bottom-right square solid behind
      return (
        <svg {...common}>
          <rect x="9.5" y="9.5" width="10.5" height="10.5" rx="1.8" fill="currentColor" />
          <rect x="4" y="4" width="10.5" height="10.5" rx="1.8" />
        </svg>
      );
    case 'fill':
      // paint.bucket.classic silhouette
      return (
        <svg {...common}>
          <path d="M5.5 11.5L11.5 5.5L18.5 12.5L13 18C12 19 10.4 19 9.4 18L5.5 14.1C4.5 13.1 4.5 12.5 5.5 11.5Z" />
          <path d="M9.5 3.5L13.5 7.5" />
          <path d="M19 15.2C19 15.2 21 17.4 21 18.8C21 19.9 20.1 20.8 19 20.8C17.9 20.8 17 19.9 17 18.8C17 17.4 19 15.2 19 15.2Z" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'shape':
      // square.on.circle silhouette
      return (
        <svg {...common}>
          <rect x="4" y="4" width="10.5" height="10.5" rx="1.8" />
          <circle cx="15" cy="15" r="5.2" />
        </svg>
      );
    case 'text':
      // character.textbox silhouette
      return (
        <svg {...common}>
          <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
          <path d="M8.5 9.5H15.5M12 9.5V15.5" />
        </svg>
      );
    case 'rectShape':
      return (
        <svg {...common}>
          <rect x="4.5" y="6" width="15" height="12" rx="1.5" />
        </svg>
      );
    case 'ellipseShape':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="7.5" />
        </svg>
      );
    case 'triangleShape':
      return (
        <svg {...common}>
          <path d="M12 4.5L20 18.5H4L12 4.5Z" />
        </svg>
      );
    case 'diamondShape':
      return (
        <svg {...common}>
          <path d="M12 4L20 12L12 20L4 12L12 4Z" />
        </svg>
      );
    case 'lineShape':
      return (
        <svg {...common}>
          <path d="M5 19L19 5" />
        </svg>
      );
    case 'arrowShape':
      return (
        <svg {...common}>
          <path d="M5 19L19 5" />
          <path d="M11 5H19V13" />
        </svg>
      );
    case 'connectorStraight':
      return (
        <svg {...common}>
          <path d="M5 19L19 5" />
        </svg>
      );
    case 'connectorCurved':
      return (
        <svg {...common}>
          <path d="M5 18C12 18 12 6 19 6" />
          <circle cx="5" cy="18" r="1.5" fill="currentColor" stroke="none" />
          <circle cx="19" cy="6" r="1.5" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'connectorElbow':
      return (
        <svg {...common}>
          <path d="M5 18H11A1.5 1.5 0 0 0 12.5 16.5V7.5A1.5 1.5 0 0 1 14 6H19" />
          <path d="M16.5 3.8L19 6L16.5 8.2" />
        </svg>
      );
    case 'capNone':
      return (
        <svg {...common}>
          <path d="M4 12H20" />
        </svg>
      );
    case 'capArrow':
      return (
        <svg {...common}>
          <path d="M4 12H19" />
          <path d="M13.5 6.5L19.5 12L13.5 17.5" />
        </svg>
      );
    case 'capFilledArrow':
      return (
        <svg {...common}>
          <path d="M4 12H13.5" />
          <path d="M13 6.5L20 12L13 17.5Z" fill="currentColor" />
        </svg>
      );
    case 'capDot':
      return (
        <svg {...common}>
          <path d="M4 12H14.5" />
          <circle cx="17" cy="12" r="3.2" fill="currentColor" />
        </svg>
      );
    case 'capDiamond':
      return (
        <svg {...common}>
          <path d="M4 12H11.5" />
          <path d="M11.5 12L15.75 7.5L20 12L15.75 16.5Z" fill="currentColor" />
        </svg>
      );
    case 'swapDirection':
      return (
        <svg {...common}>
          <path d="M4.5 8.5H19.5M15.8 5L19.5 8.5L15.8 12" />
          <path d="M19.5 15.5H4.5M8.2 12L4.5 15.5L8.2 19" />
        </svg>
      );
    case 'dashSolid':
      return (
        <svg {...common}>
          <path d="M4 12H20" />
        </svg>
      );
    case 'dashDashed':
      return (
        <svg {...common}>
          <path d="M4 12H8M10.5 12H14.5M17 12H20" />
        </svg>
      );
    case 'dashDotted':
      return (
        <svg {...common}>
          <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="9.6" cy="12" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="14.3" cy="12" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'shapeLabel':
      return (
        <svg {...common} strokeWidth={1.8}>
          <rect x="3.5" y="6" width="17" height="12" rx="3" />
          <path d="M7.5 12H16.5" />
          <path d="M10 15H14" />
        </svg>
      );
    case 'bold':
      return (
        <svg {...common} strokeWidth={2.3}>
          <path d="M7 5H13C15 5 16.5 6.3 16.5 8.2C16.5 10 15.2 11.2 13.5 11.5C15.6 11.8 17 13.2 17 15.2C17 17.4 15.4 19 13 19H7V5Z" />
          <path d="M7 11.7H13.2" />
        </svg>
      );
    case 'italic':
      return (
        <svg {...common} strokeWidth={2}>
          <path d="M10 5H17" />
          <path d="M7 19H14" />
          <path d="M13.5 5L10.5 19" />
        </svg>
      );
    case 'underline':
      return (
        <svg {...common} strokeWidth={2}>
          <path d="M7 4.5V11C7 13.8 9.2 16 12 16C14.8 16 17 13.8 17 11V4.5" />
          <path d="M5.5 19.5H18.5" />
        </svg>
      );
    case 'strikethrough':
      return (
        <svg {...common} strokeWidth={2}>
          <path d="M4.5 12H19.5" />
          <path d="M16 7.8C16 6 14.3 4.8 12 4.8C9.7 4.8 8 6 8 7.7C8 9.2 9.1 10.1 11.4 10.8" />
          <path d="M14.2 14.6C15.4 15.2 16.2 16 16.2 17.1C16.2 18.7 14.4 19.8 12 19.8C9.6 19.8 7.8 18.6 7.8 16.9" />
        </svg>
      );
    case 'code':
      return (
        <svg {...common} strokeWidth={2}>
          <path d="M8.5 7L4 12L8.5 17" />
          <path d="M15.5 7L20 12L15.5 17" />
          <path d="M13.5 5.5L10.5 18.5" />
        </svg>
      );
    case 'superscript':
      return (
        <svg {...common} strokeWidth={1.9}>
          <path d="M4.5 9L11.5 17.5" />
          <path d="M11.5 9L4.5 17.5" />
          <path d="M15 6.8C15 5.5 16 4.7 17.3 4.7C18.5 4.7 19.4 5.4 19.4 6.5C19.4 7.5 18.6 8.2 17.2 9.1L15 10.7H19.6" />
        </svg>
      );
    case 'subscript':
      return (
        <svg {...common} strokeWidth={1.9}>
          <path d="M4.5 6.5L11.5 15" />
          <path d="M11.5 6.5L4.5 15" />
          <path d="M15 14.6C15 13.3 16 12.5 17.3 12.5C18.5 12.5 19.4 13.2 19.4 14.3C19.4 15.3 18.6 16 17.2 16.9L15 18.5H19.6" />
        </svg>
      );
    case 'imageBorder':
      return (
        <svg {...common} strokeWidth={1.9}>
          <rect x="4" y="4" width="16" height="16" rx="2" />
        </svg>
      );
    case 'blurEdges':
      return (
        <svg {...common} strokeWidth={1.8}>
          <rect x="4" y="4" width="16" height="16" rx="3" strokeDasharray="3 2.5" />
          <rect x="7.5" y="7.5" width="9" height="9" rx="1.5" fill="currentColor" fillOpacity={0.22} stroke="none" />
        </svg>
      );
    case 'caption':
      return (
        <svg {...common} strokeWidth={1.8}>
          <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
          <path d="M7.5 13.5H16.5" />
          <path d="M9.5 16H14.5" />
        </svg>
      );
    case 'shapeFillOn':
      return (
        <svg {...common}>
          <rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" fillOpacity={0.35} />
        </svg>
      );
    case 'shapeFillOff':
      return (
        <svg {...common}>
          <rect x="5" y="5" width="14" height="14" rx="2" />
        </svg>
      );
    case 'eraser':
      return (
        <svg {...common}>
          <path d="M4.5 16.5L13.2 7.8C14.1 6.9 15.5 6.9 16.4 7.8L19.7 11.1C20.6 12 20.6 13.4 19.7 14.3L14.5 19.5H7.5L4.5 16.5Z" />
          <path d="M9.5 11.5L15.5 17.5" />
          <path d="M14.5 19.5H20.5" />
        </svg>
      );
    case 'pointer':
      return (
        <svg {...common}>
          <path d="M5.5 3.5L18.5 11.2L12.6 13L10.3 19.2L5.5 3.5Z" />
        </svg>
      );
    case 'select':
      // lasso silhouette
      return (
        <svg {...common}>
          <ellipse cx="12" cy="10.5" rx="7.5" ry="5.5" />
          <circle cx="9" cy="16" r="1.6" />
          <path d="M9 17.6C9 19.5 10.6 21 13 21C14.8 21 16 20.1 16.5 19.2" />
        </svg>
      );
    case 'scenes':
      return (
        <svg {...common}>
          <rect x="4" y="8" width="16" height="11" rx="2.2" />
          <path d="M7 5H17" />
          <path d="M9.5 2.5H14.5" />
        </svg>
      );
    case 'home':
      return (
        <svg {...common}>
          <path d="M3.5 10.8L12 4L20.5 10.8" />
          <path d="M5.5 9.5V19.5H18.5V9.5" />
          <path d="M10 19.5V14H14V19.5" />
        </svg>
      );
    case 'undo':
      return (
        <svg {...common}>
          <path d="M9 14L4 9L9 4" />
          <path d="M4 9H14.5C17.8 9 20 11.2 20 14.5C20 17.8 17.8 20 14.5 20H11" />
        </svg>
      );
    case 'redo':
      return (
        <svg {...common}>
          <path d="M15 14L20 9L15 4" />
          <path d="M20 9H9.5C6.2 9 4 11.2 4 14.5C4 17.8 6.2 20 9.5 20H13" />
        </svg>
      );
    case 'trash':
      return (
        <svg {...common}>
          <path d="M4.5 7H19.5" />
          <path d="M9.5 4H14.5" />
          <path d="M6.5 7L7.5 19.5H16.5L17.5 7" />
          <path d="M10 11V16" />
          <path d="M14 11V16" />
        </svg>
      );
    case 'copy':
      return (
        <svg {...common}>
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path d="M5 15H4.5C3.7 15 3 14.3 3 13.5V4.5C3 3.7 3.7 3 4.5 3H13.5C14.3 3 15 3.7 15 4.5V5" />
        </svg>
      );
    case 'paste':
      return (
        <svg {...common}>
          <rect x="5" y="5" width="14" height="16" rx="2" />
          <path d="M9 3.5H15V6.5H9V3.5Z" />
        </svg>
      );
    case 'duplicate':
      return (
        <svg {...common}>
          <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2" />
          <path d="M14.2 11.5V17" />
          <path d="M11.5 14.2H17" />
          <path d="M5.5 15H5C4.2 15 3.5 14.3 3.5 13.5V5C3.5 4.2 4.2 3.5 5 3.5H13.5C14.3 3.5 15 4.2 15 5V5.5" />
        </svg>
      );
    case 'image':
      return (
        <svg {...common}>
          <rect x="3.5" y="5" width="17" height="14" rx="2.2" />
          <circle cx="9" cy="10" r="1.5" />
          <path d="M20.5 15.5L15.5 11L9 17.5" />
          <path d="M12 14.5L9.5 12.5L4.5 17.5" />
        </svg>
      );
    case 'center':
      return (
        <svg {...common}>
          <path d="M4 8V5.5C4 4.7 4.7 4 5.5 4H8" />
          <path d="M16 4H18.5C19.3 4 20 4.7 20 5.5V8" />
          <path d="M20 16V18.5C20 19.3 19.3 20 18.5 20H16" />
          <path d="M8 20H5.5C4.7 20 4 19.3 4 18.5V16" />
          <circle cx="12" cy="12" r="2.5" />
        </svg>
      );
    case 'fit':
      return (
        <svg {...common}>
          <path d="M4 9V4H9" />
          <path d="M4 4L10 10" />
          <path d="M20 15V20H15" />
          <path d="M20 20L14 14" />
        </svg>
      );
    case 'moon':
      return (
        <svg {...common}>
          <path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5A7.5 7.5 0 1 0 19.5 14.5Z" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'sun':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="4" fill="currentColor" />
          <path d="M12 2.5V5M12 19V21.5M4.9 4.9L6.7 6.7M17.3 17.3L19.1 19.1M2.5 12H5M19 12H21.5M4.9 19.1L6.7 17.3M17.3 6.7L19.1 4.9" />
        </svg>
      );
    case 'warmPaper':
      return (
        <svg {...common}>
          <path d="M4.5 9.5H16.5V14.5C16.5 17 14.5 18.5 12 18.5H9C6.5 18.5 4.5 17 4.5 14.5V9.5Z" />
          <path d="M16.5 11H18.5C19.6 11 20.5 11.9 20.5 13C20.5 14.1 19.6 15 18.5 15H16.5" />
          <path d="M4 21H17" />
          <path d="M8.5 6.5C8.5 5.2 9.5 5.2 9.5 4" />
          <path d="M12.5 6.5C12.5 5.2 13.5 5.2 13.5 4" />
        </svg>
      );
    case 'rename':
      return (
        <svg {...common}>
          <path d="M12 4V20" />
          <path d="M9 4H15" />
          <path d="M9 20H15" />
          <path d="M5 9H9" />
          <path d="M15 9H19" />
        </svg>
      );
    case 'handTap':
      return (
        <svg {...common}>
          <path d="M11 11V5.5C11 4.7 11.7 4 12.5 4C13.3 4 14 4.7 14 5.5V11" />
          <path d="M14 10.5C14 9.7 14.7 9 15.5 9C16.3 9 17 9.7 17 10.5V12" />
          <path d="M17 11.5C17 10.7 17.7 10 18.5 10C19.3 10 20 10.7 20 11.5V15.5C20 18.5 17.5 21 14.5 21H12C9.5 21 7.8 19.6 6.5 17.5L4.8 14.6C4.4 13.9 4.6 13 5.3 12.6C6 12.2 6.9 12.4 7.3 13.1L9 15.5V11" />
        </svg>
      );
    case 'pencilOnly':
      return (
        <svg {...common}>
          <path d="M4 20L8.2 18.8L19.5 7.5C20.2 6.8 20.2 5.7 19.5 5L19 4.5C18.3 3.8 17.2 3.8 16.5 4.5L5.2 15.8L4 20Z" />
          <path d="M14.5 6.5L17.5 9.5" />
        </svg>
      );
    case 'saveWB':
      return (
        <svg {...common}>
          <path d="M12 4V15" />
          <path d="M8 11L12 15L16 11" />
          <path d="M4.5 15.5V18.5C4.5 19.3 5.2 20 6 20H18C18.8 20 19.5 19.3 19.5 18.5V15.5" />
        </svg>
      );
    case 'exportPNG':
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="14" height="12" rx="2" />
          <path d="M18 12V19.5" />
          <path d="M15.2 16.8L18 19.5L20.8 16.8" />
          <circle cx="8" cy="8.5" r="1.2" />
          <path d="M4.5 14.5L9 10.5L13 14.5" />
        </svg>
      );
    case 'exportJPEG':
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
          <circle cx="8.5" cy="9.2" r="1.4" />
          <path d="M4.5 16.5L9.5 12L13.5 15.5L16 13.2L19.5 16.5" />
        </svg>
      );
    case 'exportPDF':
      return (
        <svg {...common}>
          <path d="M6 3.5H14.5L18.5 7.5V20.5H6V3.5Z" />
          <path d="M14.5 3.5V7.5H18.5" />
          <path d="M9 12H15.5" />
          <path d="M9 15.5H13.5" />
        </svg>
      );
    case 'importPDF':
      return (
        <svg {...common}>
          <path d="M6 3.5H14.5L18.5 7.5V20.5H6V3.5Z" />
          <path d="M14.5 3.5V7.5H18.5" />
          <path d="M12 16.5V10.5" />
          <path d="M9.5 13L12 10.5L14.5 13" />
        </svg>
      );
    case 'pages':
      return (
        <svg {...common}>
          <rect x="6.5" y="3.5" width="12.5" height="15" rx="1.8" />
          <path d="M4.5 7.5V19C4.5 19.8 5.2 20.5 6 20.5H15.5" />
          <path d="M9.5 8.5H16" />
          <path d="M9.5 12H14.5" />
        </svg>
      );
    case 'scrollContinuous':
      return (
        <svg {...common}>
          <rect x="6" y="3.5" width="12" height="7" rx="1.5" />
          <rect x="6" y="13.5" width="12" height="7" rx="1.5" />
        </svg>
      );
    case 'scrollHorizontal':
      return (
        <svg {...common}>
          <path d="M2.5 5.5H4.5C5.2 5.5 5.8 6.1 5.8 6.8V17.2C5.8 17.9 5.2 18.5 4.5 18.5H2.5" />
          <rect x="8.2" y="5.5" width="7.6" height="13" rx="1.5" />
          <path d="M21.5 5.5H19.5C18.8 5.5 18.2 6.1 18.2 6.8V17.2C18.2 17.9 18.8 18.5 19.5 18.5H21.5" />
        </svg>
      );
    case 'scrollSingle':
      return (
        <svg {...common}>
          <rect x="5.5" y="4" width="13" height="16" rx="2" />
          <path d="M9 9.5H15M9 13.5H13" />
        </svg>
      );
    case 'scrollTwoPage':
      return (
        <svg {...common}>
          <rect x="3" y="4.5" width="8" height="15" rx="1.4" />
          <rect x="13" y="4.5" width="8" height="15" rx="1.4" />
        </svg>
      );
    case 'openFile':
    case 'folder':
      return (
        <svg {...common}>
          <path d="M3.5 7.5C3.5 6.4 4.4 5.5 5.5 5.5H9.5L11.5 7.5H18.5C19.6 7.5 20.5 8.4 20.5 9.5V17.5C20.5 18.6 19.6 19.5 18.5 19.5H5.5C4.4 19.5 3.5 18.6 3.5 17.5V7.5Z" />
        </svg>
      );
    case 'help':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M9.5 9.5C9.5 8.1 10.6 7 12 7C13.4 7 14.5 8.1 14.5 9.5C14.5 10.6 13.7 11.4 12.6 11.8C12.2 12 12 12.3 12 12.8V13.5" />
          <circle cx="12" cy="16.5" r="0.8" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'about':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11V16.5" />
          <circle cx="12" cy="7.8" r="0.9" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'more':
      return (
        <svg {...common}>
          <circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'chevronLeft':
      return (
        <svg {...common}>
          <path d="M15 6L9 12L15 18" />
        </svg>
      );
    case 'chevronRight':
      return (
        <svg {...common}>
          <path d="M9 6L15 12L9 18" />
        </svg>
      );
    case 'chevronDown':
      return (
        <svg {...common}>
          <path d="M6 9L12 15L18 9" />
        </svg>
      );
    case 'chevronUp':
      return (
        <svg {...common}>
          <path d="M6 15L12 9L18 15" />
        </svg>
      );
    case 'sidebarLeft':
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
          <path d="M9.5 4.5V19.5" />
          <path d="M6 9H7.5M6 12H7.5M6 15H7.5" />
        </svg>
      );
    case 'returnBack':
      return (
        <svg {...common}>
          <path d="M9 14L4 9L9 4" />
          <path d="M4 9H14.5C17.5 9 20 11.5 20 14.5C20 17.5 17.5 20 14.5 20H11" />
        </svg>
      );
    case 'returnForward':
      return (
        <svg {...common}>
          <path d="M15 14L20 9L15 4" />
          <path d="M20 9H9.5C6.5 9 4 11.5 4 14.5C4 17.5 6.5 20 9.5 20H13" />
        </svg>
      );
    case 'lockOpen':
      return (
        <svg {...common}>
          <rect x="5" y="11" width="14" height="9.5" rx="2" />
          <path d="M8.5 11V7.5C8.5 5.6 10.1 4 12 4C13.6 4 14.9 5 15.3 6.5" />
        </svg>
      );
    case 'scribble':
      return (
        <svg {...common}>
          <path d="M4 17.5C6.5 17.5 11.5 12 14 7.5C15.2 5.4 13.5 4.2 11.8 5.6C9.5 7.5 7 12.2 8.2 14.4C9.4 16.5 13.5 12.8 16.2 10.8C17.4 9.9 18 11.4 16.6 13.2C15.2 15 15.4 17.5 20 17.5" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...common}>
          <path d="M12 5V19M5 12H19" />
        </svg>
      );
    case 'minus':
      return (
        <svg {...common}>
          <path d="M5 12H19" />
        </svg>
      );
    case 'grid':
      return (
        <svg {...common}>
          <rect x="4" y="4" width="16" height="16" rx="2" />
          <path d="M9.3 4V20M14.7 4V20M4 9.3H20M4 14.7H20" />
        </svg>
      );
    case 'dots':
      return (
        <svg {...common}>
          {[6, 12, 18].map((x) =>
            [6, 12, 18].map((y) => (
              <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" fill="currentColor" stroke="none" />
            ))
          )}
        </svg>
      );
    case 'ruled':
      return (
        <svg {...common}>
          <path d="M4 6H20M4 10H20M4 14H20M4 18H20" />
        </svg>
      );
    case 'plain':
      return (
        <svg {...common}>
          <rect x="4" y="5" width="16" height="14" rx="2" />
        </svg>
      );
    case 'clock':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7.5V12L15 14" />
        </svg>
      );
    case 'pin':
      return (
        <svg {...common}>
          <path d="M15 4.5L19.5 9L17 11.5L15.5 10L12.5 13L13.5 16L11.5 18L7.5 14L4 17.5" />
          <path d="M10.5 11L6 6.5L8 4.5L11 5.5L14 2.5" />
        </svg>
      );
    case 'pinSlash':
      return (
        <svg {...common}>
          <path d="M4 4L20 20" />
          <path d="M15 4.5L19.5 9L17 11.5" />
          <path d="M9.5 15.5L4 20" />
        </svg>
      );
    case 'search':
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="6.5" />
          <path d="M16 16L20.5 20.5" />
        </svg>
      );
    case 'book':
      return (
        <svg {...common}>
          <path d="M4.5 5.5A2.5 2.5 0 0 1 7 3H19.5V19.5H7A2.5 2.5 0 0 0 4.5 21V5.5Z" />
          <path d="M4.5 18.5A2.5 2.5 0 0 1 7 16H19.5" />
          <path d="M9 7.5H15.5" />
        </svg>
      );
    case 'list':
      return (
        <svg {...common}>
          <path d="M8 6H20M8 12H20M8 18H20" />
          <circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none" />
          <circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none" />
          <circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'thumbnails':
      return (
        <svg {...common}>
          <rect x="4" y="4" width="6.5" height="6.5" rx="1.4" />
          <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.4" />
          <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.4" />
          <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.4" />
        </svg>
      );
    case 'sort':
      return (
        <svg {...common}>
          <path d="M8 5V19M8 5L4.5 8.5M8 5L11.5 8.5" />
          <path d="M16 19V5M16 19L12.5 15.5M16 19L19.5 15.5" />
        </svg>
      );
    case 'lock':
      return (
        <svg {...common}>
          <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
          <path d="M8.5 10.5V7.5C8.5 5.6 10.1 4 12 4C13.9 4 15.5 5.6 15.5 7.5V10.5" />
        </svg>
      );
    case 'wand':
      return (
        <svg {...common}>
          <path d="M4.5 19.5L15 9" />
          <path d="M15 4V6.5M15 11.5V14M10 9H12.5M17.5 9H20" />
          <path d="M12 6L13.2 7.2M16.8 10.8L18 12" />
        </svg>
      );
    case 'eyedropper':
      return (
        <svg {...common}>
          <path d="M18.8 5.2a2.4 2.4 0 0 1 0 3.4l-2.4 2.4 1.1 1.1-1.5 1.5-1.1-1.1-6.2 6.2a2.5 2.5 0 0 1-1.3.7l-2.9.6.6-2.9a2.5 2.5 0 0 1 .7-1.3l6.2-6.2-1.1-1.1 1.5-1.5 1.1 1.1 2.4-2.4a2.4 2.4 0 0 1 3.4 0Z" />
        </svg>
      );
    case 'arrowsH':
      return (
        <svg {...common}>
          <path d="M4 12H20" />
          <path d="M8 8L4 12L8 16" />
          <path d="M16 8L20 12L16 16" />
        </svg>
      );
    case 'arrowsV':
      return (
        <svg {...common}>
          <path d="M12 4V20" />
          <path d="M8 8L12 4L16 8" />
          <path d="M8 16L12 20L16 16" />
        </svg>
      );
    case 'playRect':
      return (
        <svg {...common}>
          <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
          <path d="M10 9.2L15.2 12L10 14.8Z" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'replace':
      return (
        <svg {...common}>
          <rect x="4" y="4" width="10.5" height="10.5" rx="2" fill="currentColor" />
          <rect x="9.5" y="9.5" width="10.5" height="10.5" rx="2" />
        </svg>
      );
    case 'blend':
      return (
        <svg {...common}>
          <rect x="4" y="4" width="10.5" height="10.5" rx="2" />
          <rect x="9.5" y="9.5" width="10.5" height="10.5" rx="2" />
        </svg>
      );
    case 'circleFull':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="7.5" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'circleDotted':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="7.5" strokeDasharray="3 3" />
        </svg>
      );
    case 'layers':
      return (
        <svg {...common}>
          <path d="M12 4L3.5 8.5L12 13L20.5 8.5L12 4Z" />
          <path d="M3.5 12.5L12 17L20.5 12.5" />
          <path d="M3.5 16.5L12 21L20.5 16.5" />
        </svg>
      );
    case 'sliders':
      return (
        <svg {...common}>
          <path d="M4 7H20M4 12H20M4 17H20" />
          <circle cx="9" cy="7" r="2" fill="currentColor" />
          <circle cx="15" cy="12" r="2" fill="currentColor" />
          <circle cx="10" cy="17" r="2" fill="currentColor" />
        </svg>
      );
    case 'dock':
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
          <path d="M7.5 16H16.5" strokeWidth="2.4" />
        </svg>
      );
    case 'rotateReset':
      return (
        <svg {...common}>
          <path d="M4.5 11A7.5 7.5 0 1 1 6.7 17.3" />
          <path d="M4.5 6.5V11H9" />
        </svg>
      );
    case 'rotateCw':
      return (
        <svg {...common}>
          <path d="M19.5 11A7.5 7.5 0 1 0 17.3 17.3" />
          <path d="M19.5 6.5V11H15" />
        </svg>
      );
    case 'palette':
      return (
        <svg {...common}>
          <path d="M12 3a9 9 0 0 0 0 18h1.5a2.5 2.5 0 0 0 0-5H12a2 2 0 0 1 0-4h4.5A4.5 4.5 0 0 0 21 7.5C21 5 17 3 12 3Z" />
          <circle cx="8" cy="10" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="11.5" cy="7.5" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="15.5" cy="9" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="7.5" cy="14" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'zoomIn':
      return (
        <svg {...common}>
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="M15.5 15.5L20 20" />
          <path d="M10.5 8V13M8 10.5H13" />
        </svg>
      );
    case 'zoomOut':
      return (
        <svg {...common}>
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="M15.5 15.5L20 20" />
          <path d="M8 10.5H13" />
        </svg>
      );
    case 'restore':
      return (
        <svg {...common}>
          <path d="M3.5 12A8.5 8.5 0 1 0 6 6" />
          <path d="M3.5 4V8.5H8" />
        </svg>
      );
    case 'close':
      return (
        <svg {...common}>
          <path d="M6 6L18 18M18 6L6 18" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common}>
          <path d="M5 12.5L10 17.5L19 7" />
        </svg>
      );
    case 'arrowUp':
      return (
        <svg {...common}>
          <path d="M12 19V5M6.5 10.5L12 5L17.5 10.5" />
        </svg>
      );
    case 'arrowDown':
      return (
        <svg {...common}>
          <path d="M12 5V19M6.5 13.5L12 19L17.5 13.5" />
        </svg>
      );
    case 'externalLink':
      return (
        <svg {...common}>
          <path d="M14 4H20V10" />
          <path d="M10 14L20 4" />
          <path d="M18 14V18.5C18 19.3 17.3 20 16.5 20H5.5C4.7 20 4 19.3 4 18.5V7.5C4 6.7 4.7 6 5.5 6H10" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3.2" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      );
    case 'upload':
      return (
        <svg {...common}>
          <path d="M12 15V4" />
          <path d="M7.5 8.5L12 4L16.5 8.5" />
          <path d="M4 15V18.5C4 19.3 4.7 20 5.5 20H18.5C19.3 20 20 19.3 20 18.5V15" />
        </svg>
      );
    case 'download':
      return (
        <svg {...common}>
          <path d="M12 4V15" />
          <path d="M7.5 10.5L12 15L16.5 10.5" />
          <path d="M4 15V18.5C4 19.3 4.7 20 5.5 20H18.5C19.3 20 20 19.3 20 18.5V15" />
        </svg>
      );
    case 'themeSystem':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 3.5A8.5 8.5 0 0 1 12 20.5Z" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'sparkles':
      return (
        <svg {...common}>
          <path d="M12 3L13.9 8.6L19.5 10.5L13.9 12.4L12 18L10.1 12.4L4.5 10.5L10.1 8.6L12 3Z" />
          <path d="M19 3.5V6.5M17.5 5H20.5" />
          <path d="M5.5 16.5V19.5M4 18H7" />
        </svg>
      );
    case 'printer':
      return (
        <svg {...common}>
          <path d="M6.5 9V4.5H17.5V9" />
          <path d="M6.5 16H5.5C4.4 16 3.5 15.1 3.5 14V11C3.5 9.9 4.4 9 5.5 9H18.5C19.6 9 20.5 9.9 20.5 11V14C20.5 15.1 19.6 16 18.5 16H17.5" />
          <rect x="6.5" y="13.5" width="11" height="6" rx="1" />
          <circle cx="17" cy="11.5" r="0.8" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'bookmark':
      return (
        <svg {...common}>
          <path d="M6 4h12a1 1 0 0 1 1 1v15l-7-4-7 4V5a1 1 0 0 1 1-1z" />
        </svg>
      );
    case 'bookmarkFilled':
      return (
        <svg {...common}>
          <path d="M6 4h12a1 1 0 0 1 1 1v15l-7-4-7 4V5a1 1 0 0 1 1-1z" fill="currentColor" />
        </svg>
      );
    case 'eye':
      return (
        <svg {...common}>
          <path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
    case 'markdown':
      return (
        <svg {...common}>
          <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
          <path d="M6 15V9L9 12.5L12 9V15" />
          <path d="M16.5 9V15M14.2 12.8L16.5 15L18.8 12.8" />
        </svg>
      );
    case 'splitView':
      return (
        <svg {...common}>
          <rect x="3" y="4.5" width="18" height="15" rx="2.2" />
          <path d="M12 4.5V19.5" />
        </svg>
      );
    case 'editDoc':
      return (
        <svg {...common}>
          <path d="M12 20H20.5" />
          <path d="M16.5 3.5C17.3 2.7 18.7 2.7 19.5 3.5L20.5 4.5C21.3 5.3 21.3 6.7 20.5 7.5L8.5 19.5L4 20.5L5 16L16.5 3.5Z" />
        </svg>
      );
    case 'typography':
      return (
        <svg {...common}>
          <path d="M3.5 18L8 6L12.5 18" />
          <path d="M5 14H11" />
          <path d="M15.5 12.2C16.2 11.4 17.2 11 18.3 11C19.8 11 20.5 11.8 20.5 13.2V18" />
          <path d="M20.5 14.8H17.4C15.9 14.8 15 15.5 15 16.5C15 17.5 15.9 18.2 17.3 18.2C18.6 18.2 19.8 17.6 20.5 16.6" />
        </svg>
      );
    case 'refresh':
      return (
        <svg {...common}>
          <path d="M20 12A8 8 0 1 1 17.7 6.3" />
          <path d="M20 4V9H15" />
        </svg>
      );
    case 'link':
      return (
        <svg {...common}>
          <path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L10.7 5.2" />
          <path d="M14 11a5 5 0 0 0-7.07 0L4.8 13.1a5 5 0 0 0 7.07 7.07l1.4-1.4" />
        </svg>
      );
    case 'quote':
      return (
        <svg {...common}>
          <path d="M10 8H6a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h2v2a3 3 0 0 1-3 3" />
          <path d="M20 8h-4a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h2v2a3 3 0 0 1-3 3" />
        </svg>
      );
    case 'table':
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
          <path d="M3.5 9.5H20.5M3.5 14.5H20.5M10 9.5V19.5M15 9.5V19.5" />
        </svg>
      );
    case 'taskList':
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="5" height="5" rx="1" />
          <path d="M4.8 7L6 8.2L7.7 5.8" />
          <path d="M11.5 7H20.5" />
          <rect x="3.5" y="14.5" width="5" height="5" rx="1" />
          <path d="M11.5 17H20.5" />
        </svg>
      );
    case 'mathSigma':
      return (
        <svg {...common}>
          <path d="M18 5H6L13 12L6 19H18" />
        </svg>
      );
    case 'diagram':
      return (
        <svg {...common}>
          <rect x="3.5" y="4" width="6.5" height="5" rx="1.2" />
          <rect x="14" y="4" width="6.5" height="5" rx="1.2" />
          <rect x="8.75" y="15" width="6.5" height="5" rx="1.2" />
          <path d="M6.75 9V12H17.25V9M12 12V15" />
        </svg>
      );
    case 'htmlDoc':
      return (
        <svg {...common}>
          <path d="M6 3.5H14.5L18.5 7.5V20.5H6V3.5Z" />
          <path d="M14.5 3.5V7.5H18.5" />
          <path d="M10.5 12L8.5 14L10.5 16" />
          <path d="M14 12L16 14L14 16" />
        </svg>
      );
  }
};

export type SealShieldStatus =
  | 'validTrusted'
  | 'validUntrusted'
  | 'validExpired'
  | 'validModifiedAfterSigning'
  | 'invalid'
  | null;

export const SealShieldIcon: React.FC<{
  status: SealShieldStatus;
  size?: number;
}> = ({ status, size = 16 }) => {
  if (status === 'invalid') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 2l7 4v6c0 5-3.5 9-7 10-3.5-1-7-5-7-10V6l7-4z" />
        <path d="M9.5 9.5l5 5M14.5 9.5l-5 5" />
      </svg>
    );
  }
  if (status === 'validUntrusted' || status === 'validExpired' || status === 'validModifiedAfterSigning') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 2l7 4v6c0 5-3.5 9-7 10-3.5-1-7-5-7-10V6l7-4z" />
        <path d="M12 8v4M12 16h.01" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2l7 4v6c0 5-3.5 9-7 10-3.5-1-7-5-7-10V6l7-4z" />
      <path d="M8.5 12.2l2.3 2.3 4.8-4.8" />
    </svg>
  );
};
