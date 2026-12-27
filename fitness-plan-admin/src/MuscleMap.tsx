import { useId, type CSSProperties } from 'react';

type Group = '肩' | '胸' | '背' | '手臂' | '核心' | '腿';
type Areas = Partial<Record<Group, string[]>>;

// Paths are authored in one coordinate system. Bilateral muscles are mirrored about the midline.
const front: Areas = {
  肩: ['M53 53 C46 54 40 55 35 60 C30 64 28 70 28 76 C28 79 35 77 39 72 C43 66 47 61 53 53 Z'],
  胸: ['M68 58 C63 54 55 55 51 58 C47 61 43 67 42 73 C41 79 46 82 52 82 C58 82 63 81 68 79 C70 76 70 65 68 58 Z'],
  手臂: ['M30 82 C33 81 37 79 38 78 C38 83 36 88 35 94 C34 103 30 111 26 113 C23 111 24 103 26 95 C27 89 28 85 30 82 Z',
    'M23 118 C25 117 29 118 30 116 C30 123 27 129 25 135 C23 142 20 149 18 150 C16 150 16 147 17 143 C18 135 20 125 23 118 Z'],
  核心: ['M67 85 C63 85 60 86 58 88 C56 90 56 94 58 95 C61 96 65 96 68 94 C69 92 69 87 67 85 Z M67 98 C63 98 59 98 57 100 C56 102 56 106 58 107 C61 109 65 108 68 106 C69 104 69 99 67 98 Z M67 111 C63 111 59 110 57 112 C56 117 59 126 62 133 C64 137 67 138 68 135 C69 129 69 115 67 111 Z',
    'M43 82 C46 84 51 85 54 87 C53 93 51 98 52 106 C52 116 55 125 56 132 C53 132 50 128 47 124 C44 119 46 112 45 106 C44 98 43 89 43 82 Z'],
  腿: ['M49 137 C54 138 60 145 63 151 C64 160 64 170 65 179 C66 191 63 205 61 210 C58 211 55 203 54 197 C52 184 51 175 49 167 C46 158 45 142 49 137 Z',
    'M67 153 Q70 182 66 204 L63 212 Q69 209 70 198 Q72 176 72 158 Z',
    'M61 220 Q58 225 58 235 Q58 253 60 267 L62 283 L67 283 Q68 267 69 249 Q70 230 66 220 Z'],
};
const back: Areas = {
  肩: ['M53 53 C45 53 39 55 34 60 C30 65 28 70 28 76 C29 80 36 76 40 72 C45 65 48 58 53 53 Z'],
  背: ['M69 54 C64 54 59 55 55 57 C55 62 59 69 63 76 C66 82 68 90 70 94 C71 91 71 77 71 66 C71 59 71 55 69 54 Z',
    'M45 68 C48 70 56 73 60 79 C63 85 66 92 68 99 C67 106 63 114 60 120 C55 119 50 111 47 106 C44 100 42 88 41 79 C41 74 43 70 45 68 Z',
    'M50 59 C53 62 55 65 55 68 C53 69 49 67 46 65 C46 63 48 61 50 59 Z',
    'M69 101 Q63 113 60 126 L68 137 L72 134 Z'],
  手臂: ['M30 80 Q34 82 39 76 L37 91 Q35 104 29 114 L24 114 Q25 107 24 102 Z',
    'M23 117 L31 115 Q31 122 28 133 L22 150 L16 152 L18 136 Z'],
  核心: ['M46 108 Q53 118 58 124 L57 133 L49 135 L46 125 Z'],
  腿: ['M50 136 C56 136 64 139 68 142 C71 145 71 155 68 160 C64 165 53 164 49 159 C46 155 45 146 47 142 C48 139 49 137 50 136 Z',
    'M48 163 Q57 169 62 169 L63 212 Q56 208 55 198 Q50 187 48 163 Z',
    'M65 167 L70 163 Q71 195 67 211 L64 208 Z',
    'M61 219 Q55 227 58 246 Q60 256 63 259 Q66 250 67 239 Q67 225 61 219 Z',
    'M65 261 Q65 274 63 283 L68 284 Q69 274 68 261 Z'],
};
const half = 'M75 10 C63 10 56 17 58 29 C55 31 56 37 60 41 C62 44 63 47 57 50 Q48 52 39 53 Q28 57 25 71 Q23 81 22 98 Q17 108 16 120 L12 142 L9 150 Q5 156 5 167 L7 177 Q9 179 10 171 L12 164 L14 172 Q16 173 17 166 L20 154 Q26 142 29 127 L33 112 Q39 100 40 84 Q43 85 43 99 L44 118 Q45 129 42 141 Q40 153 44 169 Q46 185 52 204 Q56 216 54 231 Q52 250 57 270 L59 286 Q57 292 51 295 Q47 300 53 302 L66 302 Q72 300 70 295 L69 284 Q71 262 72 250 Q75 232 71 217 Q71 206 73 194 L75 161';
const full = half + ' L77 194 Q79 206 79 217 Q75 232 78 250 Q79 262 81 284 L80 295 Q78 300 84 302 L97 302 Q103 300 99 295 Q93 292 91 286 L93 270 Q98 250 96 231 Q94 216 98 204 Q104 185 106 169 Q110 153 108 141 Q105 129 106 118 L107 99 Q107 85 110 84 Q111 100 117 112 L121 127 Q124 142 130 154 L133 166 Q134 173 136 172 L138 164 L140 171 Q141 179 143 177 L145 167 Q145 156 141 150 L138 142 L134 120 Q133 108 128 98 Q127 81 125 71 Q122 57 111 53 Q102 52 93 50 C87 47 88 44 90 41 C94 37 95 31 92 29 C94 17 87 10 75 10 Z';

export function MuscleMap({ values, selected, onSelect }: {
  values: Record<string, number>; selected: string; onSelect: (group: Group) => void;
}) {
  const id = useId();
  const max = Math.max(1, ...Object.values(values));
  return <div className="muscle-map">
    {([{ label: '正面', areas: front }, { label: '背面', areas: back }]).map(({ label, areas }) =>
      <figure key={label}>
        <svg viewBox="0 5 150 304" aria-label={label + '肌群'} className="muscle-figure">
          <defs><clipPath id={id + label}><path d={full} /></clipPath></defs>
          <path d={full} className="muscle-outline" />
          <g clipPath={'url(#' + id + label + ')'}>
          <path d={label === '正面' ? 'M64 30 L68 30 M82 30 L86 30 M72 41 Q75 42 78 41 M66 46 L71 54 M84 46 L79 54 M75 58 L75 143'
            : 'M64 45 Q75 52 86 45 M75 51 L75 145 M73 151 L77 151'} className="muscle-detail" fill="none" />
          {Object.entries(areas).map(([name, paths]) => {
            const group = name as Group;
            const count = values[group] ?? 0;
            const strength = count ? .24 + .55 * Math.sqrt(count / max) : .08;
            return <g key={group} role="button" tabIndex={0} aria-pressed={selected === group}
              aria-label={label + group + ' ' + count + ' 组'}
              className="muscle-region" style={{ '--muscle-intensity': strength } as CSSProperties}
              onClick={() => onSelect(group)} onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(group); }
              }}>
              <title>{group + ' · ' + count + ' 组'}</title>
              {paths.map(path => <path key={path} d={path} />)}
              {paths.map(path => <path key={'right-' + path} d={path} transform="translate(150 0) scale(-1 1)" />)}
            </g>;
          })}
          </g>
          <path d={full} className="muscle-silhouette-border" />
        </svg>
        <figcaption>{label}</figcaption>
      </figure>)}
  </div>;
}
