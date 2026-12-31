// 等距投影的多层安全芯片，线路、引脚和发光内核由矢量绘制，任意屏幕密度下清晰。
export function Chip() {
  return (
    <svg className="chip" viewBox="0 0 420 300" fill="none" aria-hidden>
      <defs>
        <linearGradient id="rim" x2="1" y2=".4">
          <stop stopColor="#baa7ff" />
          <stop offset=".3" stopColor="#8550ff" />
          <stop offset=".53" stopColor="#e2d6ff" />
          <stop offset="1" stopColor="#8a72f4" />
        </linearGradient>
        <linearGradient id="face" x2=".9" y2=".85">
          <stop stopColor="#b096ff" />
          <stop offset=".47" stopColor="#8b64ff" />
          <stop offset="1" stopColor="#5425e0" />
        </linearGradient>
        <linearGradient id="slab">
          <stop stopColor="#a186ff" />
          <stop offset=".2" stopColor="#7046ef" />
          <stop offset=".47" stopColor="#6138d5" />
          <stop offset=".5" stopColor="#ab90ff" />
          <stop offset=".55" stopColor="#532bb8" />
          <stop offset="1" stopColor="#8459fe" />
        </linearGradient>
        <filter id="blur" x="-60%" y="-100%" width="220%" height="300%">
          <feGaussianBlur stdDeviation="13" />
        </filter>
        <path
          id="plate"
          d="M-111 -7 -13 -64 Q0 -72 13 -64L111 -7Q124 0 111 8L13 65Q0 73 -13 65L-111 8Q-124 0 -111 -7Z"
        />
        <path
          id="edge"
          d="M-117 0V13Q-117 18 -110 22L-13 79Q0 87 13 79L110 22Q117 18 117 13V0Z"
        />
        <g id="pins">
          {Array.from({ length: 14 }, (_, i) => (
            <path
              key={i}
              d={`M${12 + i * 7.15} ${67 - i * 4.14}l10 6v6l7 4`}
              strokeWidth="3"
              stroke="url(#rim)"
              strokeLinejoin="round"
            />
          ))}
        </g>
      </defs>
      <g transform="translate(214 175)">
        {[-1, 1].flatMap((x) =>
          [-1, 1].map((y) => (
            <g key={x + "-" + y} transform={`scale(${x} ${y})`}>
              {Array.from({ length: 9 }, (_, i) => {
                const dx = 25 + i * 12,
                  dy = 60 - i * 7;
                const len = 20 + ((i * 67) % 45),
                  endX = dx + len + 31,
                  endY = dy + len * 0.58;
                return (
                  <g key={i}>
                    <path
                      stroke="#a996ee"
                      opacity=".52"
                      strokeWidth="1.1"
                      d={`M${dx} ${dy}l${len} ${len * 0.58}h31l110 64`}
                    />
                    {i % 2 === 0 ? (
                      <circle
                        cx={endX}
                        cy={endY}
                        r="3"
                        fill="#b39bf6"
                        stroke="#f8f6ff"
                      />
                    ) : (
                      <path
                        stroke="white"
                        strokeWidth="2.6"
                        d={`M${dx + len} ${endY}h16`}
                      />
                    )}
                  </g>
                );
              })}
            </g>
          )),
        )}
        <use
          href="#plate"
          y="20"
          fill="#6230de"
          opacity=".48"
          filter="url(#blur)"
        />
        <use
          href="#plate"
          y="9"
          fill="url(#slab)"
          stroke="#815ad7"
          strokeWidth="2"
        />
        <use href="#plate" fill="#e7deff" stroke="white" strokeWidth="1.6" />
        <use href="#plate" y="-7" fill="url(#rim)" />
        <use
          href="#plate"
          y="-14"
          fill="#eae2ff"
          stroke="#fff"
          strokeWidth="1.5"
        />
        <use href="#pins" y="-15" />
        <use href="#pins" y="-15" transform="scale(-1 1)" />
        <use href="#edge" y="-39" fill="url(#slab)" />
        <use
          href="#plate"
          y="-39"
          fill="url(#rim)"
          stroke="#eee9ff"
          strokeWidth="2"
        />
        <g transform="translate(0 -43) scale(.92)">
          <use href="#edge" y="-7" fill="url(#slab)" />
          <use
            href="#plate"
            y="-7"
            fill="url(#face)"
            stroke="white"
            strokeWidth="1.3"
          />
          <use
            href="#plate"
            y="-10"
            transform="scale(.86)"
            stroke="#e1d0ff"
            strokeWidth="1"
            opacity=".58"
          />
          <g
            transform="matrix(.96 -.55 .96 .55 1 -9)"
            stroke="#fff"
            strokeWidth="6.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          >
            <path
              d="M0 -42C8 -34 23 -30 33 -30V-3C33 20 13 35 0 42C-13 35 -33 20 -33 -3V-30C-23 -30 -8 -34 0 -42Z"
              fill="#ffffff"
              fillOpacity=".13"
            />
            <path d="M-8 -6 -10 8 16 4" />
          </g>
        </g>
      </g>
    </svg>
  );
}
