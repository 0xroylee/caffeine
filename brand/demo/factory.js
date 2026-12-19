/* Caffeine's factory and its crew. The five character drawings come from brand/mascot/crew. */
(() => {
  const ink = "#542d22";
  const paper = "#fffbf3";
  const teal = "#36b49a";

  function windowPane(x, y, width, height) {
    return `<g transform="translate(${x} ${y})">
      <path d="M0 ${height}V${width / 2}a${width / 2} ${width / 2} 0 0 1 ${width} 0v${height - width / 2}z" fill="#dfb486" stroke-width="3.5"/>
      <path d="M10 ${height}V${width / 2}a${width / 2 - 10} ${width / 2 - 10} 0 0 1 ${width - 20} 0v${height - width / 2}z" fill="#e0ece1" stroke-width="2.5"/>
      <path d="M12 ${height - 27}q28-24 58-12t${width - 80} 0v38H12Z" fill="#c7deca" stroke="none"/>
      <path d="M${width / 2} 10v${height - 11}M10 ${width / 2}h${width - 20}M10 ${height - 55}h${width - 20}" fill="none" stroke-width="3.5"/>
      <path d="M22 ${width / 2 - 12}l16-22m-13 44 38-48M${width - 54} ${height - 65}l27-30" fill="none" stroke="#fffbf3" stroke-width="3.5"/>
      <path d="M-8 ${height}h${width + 16}l-3 10H-5z" fill="#f2d5a4" stroke-width="3"/>
      <path d="M0 ${height + 4}h${width}" fill="none" stroke="#c99765" stroke-width="1.5"/>
    </g>`;
  }

  function dial(x, y, radius, angle, outside = "#dfa177") {
    return `<g transform="translate(${x} ${y}) scale(${radius / 27})">
      <circle r="27" fill="${outside}" stroke-width="3"/>
      <circle r="21.5" fill="#fff5dc" stroke-width="2.5"/>
      <path d="M-14 8l-3 2m2-14-4-1m12-8-2-4m10 3v-5m9 8 3-4m3 12 4-1m-5 12 4 2" fill="none" stroke-width="1.7"/>
      <g class="needle" transform="rotate(${angle})">
        <path d="M-3 4 0-15 3 4z" fill="#e65d41" stroke-width="1.5"/>
        <circle r="3.5" fill="${ink}" stroke="none"/>
      </g>
    </g>`;
  }

  function gear(x, y, radius, color) {
    const points = Array.from({ length: 40 }, (_, i) => {
      const angle = Math.PI * (i / 20 - 0.5);
      const distance = radius * (i % 4 < 2 ? 1 : 0.79);
      return `${(x + Math.cos(angle) * distance).toFixed(2)},${(y + Math.sin(angle) * distance).toFixed(2)}`;
    });
    return `<g class="gear">
      <polygon points="${points.join(" ")}" fill="${color}" stroke-width="2.7"/>
      <circle cx="${x}" cy="${y}" r="${radius * 0.37}" fill="#f7dfad" stroke-width="2.4"/>
      <path d="M${x - 3} ${y + 2}l6-4" fill="none" stroke-width="1.8"/>
    </g>`;
  }

  function bolt(x, y) {
    return `<g transform="translate(${x} ${y})"><circle r="4" fill="#f8dfad" stroke-width="1.7"/><path d="m-1.6 1.6 3.2-3.2" stroke-width="1.3"/></g>`;
  }

  const rollerRow = Array.from({ length: 22 }, (_, i) => {
    const x = 118 + i * 46;
    const angle = i * 31 % 180;
    return `<g class="roller" data-axis="${x}">
      <circle cx="${x}" cy="461" r="15" fill="#a86747" stroke-width="2.2"/>
      <circle cx="${x}" cy="461" r="10" fill="#e8b76f" stroke-width="1.7"/>
      <path d="M${x - 6} 461h12" transform="rotate(${angle} ${x} 461)" fill="none" stroke-width="2"/>
    </g>`;
  }).join("");

  function crate(x, y, scale, color) {
    return `<g transform="translate(${x} ${y}) scale(${scale})">
      <path d="M0 13 24 0h94l-20 13z" fill="#f3ce8d" stroke-width="2.5"/>
      <path d="M98 13 118 0v66L98 79z" fill="#cb885a" stroke-width="2.5"/>
      <path d="M0 13h98v66H0z" fill="${color}" stroke-width="2.5"/>
      <path d="M0 34h98l20-13M0 56h98l20-13M9 14v65m81-65v65" fill="none" stroke-width="1.6"/>
      <path d="M37 26h25l-3 5H40z" fill="${ink}" stroke-width="1.4"/>
      <path d="M17 43h22m20 21h23m-64 4h13m70-45 12-8" stroke="#a36647" fill="none" stroke-width="1.4"/>
    </g>`;
  }

  // The chute and cup overlap the beans so each piece enters and leaves under a lip.
  const beanMachine = `
    <defs>
      <g id="coffee-bean" stroke="${ink}" stroke-width="2.6">
        <path d="M-18-2C-15-19 14-20 18-3S3 17-9 12Q-20 8-18-2Z"/>
        <path d="M-16 1C-4-9 4 9 16-1" fill="none" stroke="#ffe3ae" stroke-width="3.1"/>
        <path d="M-10-8q5-4 12-3" fill="none" stroke="#ffdc9d" stroke-width="2" opacity=".73"/>
      </g>
    </defs>
    <path d="M92 466h974l-11-34H104Z" fill="#ebbc79" stroke-width="3"/>
    <path d="M96 463h964" stroke="#ba6e42" stroke-width="3" stroke-dasharray="17 28" id="tread"/>
    <g fill="#824126">
      ${Array.from({length:11}, (_, i) => `
        <g class="cargo">
          <ellipse rx="18" ry="3.8" fill="#925a38" stroke="none" opacity=".34"/>
          <use href="#coffee-bean" fill="${['#a45228', '#813d25', '#b96735'][i%3]}"/>
        </g>`).join('')}
    </g>

    <!-- Metering hopper -->
    <g transform="translate(8 0)">
    <path d="M30 274H126L107 342H51Z" fill="#fff2d7" stroke-width="3"/>
    ${[[53,295,-27],[81,293,9],[105,295,-37],[64,312,28],[92,311,-17],[79,327,13]]
      .map(([x,y,angle])=>`<use href="#coffee-bean" transform="translate(${x} ${y}) rotate(${angle}) scale(.7)" fill="#a45126"/>`).join('')}
    <path d="M36 287l11 37m0-32 5 18" stroke="${paper}" stroke-width="3" opacity=".8"/>
    <path d="M29 267h100v12H29zm17 68h66l-14 34 12 16-32 13-18-29Z" fill="${teal}" stroke-width="3.6"/>
    <path d="m70 395 41-18 6 12-41 18Z" fill="#f8d669" stroke-width="3.2"/>
    <g id="meter">
      <circle cx="80" cy="352" r="15" fill="#ffefc9" stroke-width="2.6"/>
      <path d="M70 352h20m-10-10v20" stroke-width="3"/>
    </g>

    </g>
    <!-- The front wall catches each falling bean. -->
    <g id="cup" transform="translate(-18 0)">
      <path d="M1129 539q44-17 36 20-6 24-42 23" stroke-width="17" fill="none"/>
      <path d="M1129 539q44-17 36 20-6 24-42 23" stroke-width="9" stroke="#fff3dc" fill="none"/>
      <path d="M1050 520q-3 59 31 77h34q32-22 28-77Z" fill="#fff6df" stroke-width="4"/>
      <path d="M1051 526q40 6 90 0" stroke-width="4" fill="none"/>
      <use href="#coffee-bean" transform="translate(1097 559) rotate(-38) scale(.95)" fill="${ink}"/>
      <path d="M1034 594q60 5 126 0l-17 14h-93Z" fill="${teal}" stroke-width="3.5"/>
    </g>
    <path id="cup-taps" d="M1126 488l5-10m4 17 11-7m-6 16h10" fill="none" stroke-width="4"/>
  `;

  const crew = `
<g id="bean">
  <g transform="translate(100 252) scale(0.252) translate(332 365) scale(1) translate(-1070 -365)">
    <path fill="#542D22" stroke="#542D22" stroke-width="11" d="M928 680C866 666 820 721 918 713L994 710L991 677ZM1095 680L1090 708C1156 709 1256 731 1218 689Q1196 666 1155 681Z"/>
  </g>
  <g id="bean-wave">
  <g transform="translate(100 252) scale(0.252) translate(332 365) scale(1) translate(-1070 -365)">
    <path fill="#FFF0CD" stroke="#542D22" stroke-width="11" d="M1186 387Q1241 415 1292 348C1278 292 1321 282 1335 315C1340 282 1392 270 1374 307C1421 278 1414 370 1343 385Q1291 504 1217 497Z"/>
    <path fill="none" stroke="#542D22" stroke-width="11" d="M1333 312L1344 332"/>
  </g>
  </g>
  <g transform="translate(100 252) scale(0.252) translate(332 365) scale(1) translate(-1070 -365)">
    <path fill="none" stroke="#542D22" stroke-width="25" d="M803 230Q825 87 977 117L1133 110Q1243 102 1267 206"/>
    <path fill="#FFF0CD" stroke="#542D22" stroke-width="12" d="M857 411C803 363 804 231 878 165Q1026 59 1186 153C1241 202 1274 358 1201 410Q1030 507 857 411Z"/>
    <path fill="#A34F26" stroke="#542D22" stroke-width="12" d="M1182 211C1201 163 1285 146 1314 215C1359 317 1295 357 1240 335Q1226 259 1182 211Z"/>
    <path fill="none" stroke="#FFF0CD" stroke-width="12" d="M1262 191C1253 241 1312 267 1290 314"/>
    <path fill="#A34F26" stroke="#542D22" stroke-width="12" d="M849 187C928 187 916 303 873 354C838 394 750 383 755 296C758 238 788 185 849 187Z"/>
    <path fill="none" stroke="#FFF0CD" stroke-width="14" d="M848 208C799 260 854 303 805 356"/>
    <path fill="#FFDDBB" stroke="#542D22" stroke-width="12" d="M925 312C934 239 1013 185 1102 192C1219 198 1257 377 1092 397C987 410 915 381 925 312Z"/>
    <path fill="#FFFBF3" stroke="#542D22" stroke-width="9" d="M985 268C985 209 1052 203 1056 268C1061 331 983 341 985 268ZM1097 255C1097 198 1158 194 1164 254C1169 313 1100 324 1097 255Z"/>
    <path fill="#542D22" stroke="#542D22" stroke-width="0" d="M1055 289C1014 310 1008 217 1044 236Q1064 252 1055 289ZM1161 273C1130 296 1113 210 1149 221Q1167 241 1161 273Z"/>
    <path fill="none" stroke="#542D22" stroke-width="8" d="M1078 297Q1103 278 1104 303L1098 311"/>
    <path fill="none" stroke="#542D22" stroke-width="12" d="M1052 334Q1091 365 1131 329"/>
    <path fill="#36B49A" stroke="#542D22" stroke-width="12" d="M882 183C913 84 937 50 972 37C1034 11 1108 9 1136 34Q1158 55 1172 121Q1216 132 1212 168Q1010 138 882 183Z"/>
    <path fill="none" stroke="#542D22" stroke-width="12" d="M999 156Q1093 128 1173 122"/>
    <path fill="#FFFBF3" stroke="#542D22" stroke-width="0" d="M987 137V96L1022 75V94L1064 72V91L1080 89L1082 65H1097L1104 129Z"/>
    <path fill="#36B49A" stroke="#542D22" stroke-width="0" d="M1004 108L1021 107V122L1004 123ZM1038 106L1055 105V120L1038 121ZM1072 104L1089 103V118L1072 119Z"/>
    <path fill="#FFFBF3" stroke="#542D22" stroke-width="0" d="M1084 57C1065 58 1075 36 1085 42Q1090 29 1102 38C1121 28 1129 58 1104 55Q1091 65 1084 57Z"/>
    <path fill="#FFF0CD" stroke="#542D22" stroke-width="0" d="M825 463H955V601H842Z"/>
    <path fill="#FFF0CD" stroke="#542D22" stroke-width="12" d="M889 411C779 381 715 491 803 539C748 565 811 612 858 574Q881 540 845 490L875 480M831 593Q861 651 924 659L926 687L993 692L990 669Q1032 675 1089 669L1093 690L1157 685L1159 659C1288 626 1275 489 1202 407"/>
    <path fill="#FFF0CD" stroke="#542D22" stroke-width="0" d="M857 417L927 356Q950 404 1059 407Q1169 406 1193 362L1195 413L1238 490L901 611L851 586Q894 535 860 496L884 482Z"/>
    <path fill="none" stroke="#542D22" stroke-width="12" d="M889 411Q866 404 849 405M845 490L875 480M1202 407Q1224 430 1236 455"/>
    <path fill="none" stroke="#542D22" stroke-width="13" d="M1064 410C934 403 990 537 1064 410L1034 501M1072 410C1205 394 1150 522 1072 410L1100 466"/>
    <circle cx="1081" cy="498" r="18" fill="#542D22"/>
    <circle cx="1080" cy="557" r="18" fill="#542D22"/>
    <circle cx="1080" cy="614" r="18" fill="#542D22"/>
  </g>
</g>
<g id="sketch">
  <g transform="translate(306 283) scale(0.367) translate(205 209) scale(1) translate(-199 -519)">
    <path fill="#F9D83E" stroke="#542D22" stroke-width="9" d="M120 634L129 685C76 685 74 718 121 713L170 710L161 685L171 642ZM230 643L234 686L225 710C342 724 312 679 266 688L279 640Z"/>
    <path fill="#F9D83E" stroke="#542D22" stroke-width="11" d="M102 547L9 534L65 491L22 440L100 428L93 356L168 388L209 326L248 387L318 356L306 422L376 429L340 478L389 507L309 574L211 617Z"/>
    <path fill="#FFFBF3" stroke="#542D22" stroke-width="8" d="M133 486Q136 442 177 447C225 459 202 534 162 521Q130 516 133 486ZM216 482Q230 430 267 451C305 483 273 532 238 522Q210 511 216 482Z"/>
    <circle cx="182" cy="508" r="16" fill="#542D22"/>
    <circle cx="251" cy="507" r="16" fill="#542D22"/>
    <circle cx="208" cy="518" r="13" fill="#542D22"/>
    <path fill="none" stroke="#542D22" stroke-width="9" d="M162 437L206 467M217 467L261 436"/>
  </g>
  <g id="blueprint">
  <g transform="translate(306 283) scale(0.367) translate(205 209) scale(1) translate(-199 -519)">
    <path fill="#355E91" stroke="#542D22" stroke-width="10" d="M70 511L206 537L349 503L337 649L204 674L61 661Z"/>
    <path fill="none" stroke="#FFFBF3" stroke-width="4" d="M88 524L205 547L337 517L323 638L205 658L80 648ZM205 547L202 654M147 639V602L183 585V603L222 581V599L236 595L241 565L253 563L256 592L270 590V636Z"/>
    <path fill="none" stroke="#FFFBF3" stroke-width="7" d="M168 620L177 615M202 622L211 617M235 619L243 614"/>
  </g>
  </g>
  <g transform="translate(306 283) scale(0.367) translate(205 209) scale(1) translate(-199 -519)">
    <path fill="#F9D83E" stroke="#542D22" stroke-width="9" d="M93 585C93 541 35 563 36 597C35 631 104 628 93 608Q107 593 93 585ZM323 576C318 547 373 539 372 582C365 613 311 617 322 594Q310 581 323 576Z"/>
  </g>
</g>
<g id="bolt">
  <g transform="translate(516 226) scale(0.31) translate(222.5 335.5) scale(1) translate(-536.5 -394.5)">
    <path fill="#36B49A" stroke="#542D22" stroke-width="11" d="M533 504Q479 676 447 640C399 573 403 724 464 713Q503 709 472 680Q519 657 567 533ZM556 535L645 710C670 727 761 605 702 609Q678 609 654 652L588 508Z"/>
  </g>
  <g id="wrench">
  <g transform="translate(516 226) scale(0.31) translate(222.5 335.5) scale(1) translate(-536.5 -394.5)">
    <path fill="#C3BCB1" stroke="#542D22" stroke-width="10" d="M397 201L346 190C371 140 461 141 462 222L690 344C742 324 768 395 714 402Q688 402 677 374L444 275C421 325 338 309 331 246L383 258L405 234Z"/>
    <circle cx="712" cy="373" r="16" fill="#542D22"/>
    <circle cx="712" cy="373" r="8" fill="#FFFBF3"/>
  </g>
  </g>
  <g transform="translate(516 226) scale(0.31) translate(222.5 335.5) scale(1) translate(-536.5 -394.5)">
    <path fill="#36B49A" stroke="#542D22" stroke-width="10" d="M572 387Q617 464 649 375L627 351Q610 413 579 336Z"/>
    <path fill="#36B49A" stroke="#542D22" stroke-width="8" d="M626 329C630 288 666 296 650 329Q670 286 680 323Q698 328 678 353L649 347Q633 372 619 342Q611 326 626 329Z"/>
    <path fill="none" stroke="#542D22" stroke-width="7" d="M650 329L642 342M677 318L665 342M626 329Q646 330 645 344"/>
    <path fill="#36B49A" stroke="#542D22" stroke-width="10" d="M508 350Q531 271 497 220Q475 179 501 143C449 143 470 112 503 129C445 91 505 84 519 120C493 56 543 65 529 115C544 55 573 63 547 116L604 153C683 135 706 218 610 229C577 293 568 410 624 488Q645 533 600 512Q603 550 563 530C549 562 511 557 522 518Q465 568 494 489L510 379Q431 404 479 438Q449 468 449 458Q392 403 508 350Z"/>
    <path fill="#36B49A" stroke="#542D22" stroke-width="10" d="M473 435C510 417 528 476 493 487Q479 502 465 492Q432 499 449 455"/>
    <path fill="none" stroke="#542D22" stroke-width="8" d="M449 454L456 466M521 517L528 500M563 529L562 505M600 513L594 493M540 216Q577 244 645 218M537 221L542 214M594 195Q600 182 608 185"/>
    <path fill="#FFFBF3" stroke="#542D22" stroke-width="8" d="M569 230L567 253Q578 266 601 257Q632 264 635 224Q606 236 569 230ZM507 159C495 115 552 102 568 150C582 201 525 212 507 159ZM560 134C541 87 596 86 615 126C640 178 578 183 560 134Z"/>
    <path fill="none" stroke="#542D22" stroke-width="8" d="M601 235V255"/>
    <circle cx="550" cy="140" r="15" fill="#542D22"/>
    <circle cx="601" cy="118" r="15" fill="#542D22"/>
  </g>
</g>
<g id="scout">
  <g transform="translate(741 284) scale(0.373) translate(201 202.5) scale(1) translate(-1544 -527.5)">
    <path fill="#F9D83E" stroke="#542D22" stroke-width="8" d="M1474 673L1470 688C1419 691 1426 726 1508 709L1504 674ZM1561 679L1555 709C1631 726 1659 697 1599 690L1594 666Z"/>
    <path fill="#65B9E7" stroke="#542D22" stroke-width="10" d="M1391 526Q1392 432 1461 389L1470 342L1503 369Q1556 351 1612 366L1648 342L1651 389Q1715 420 1694 582C1684 730 1403 717 1391 625Q1340 603 1391 526Z"/>
    <path fill="none" stroke="#542D22" stroke-width="13" d="M1408 443L1454 455M1580 429L1602 430M1580 458L1599 457"/>
    <path fill="#FFFBF3" stroke="#542D22" stroke-width="14" d="M1457 458C1466 374 1597 388 1579 478C1565 553 1445 531 1457 458ZM1598 461C1597 372 1729 380 1715 470C1701 535 1591 541 1598 461Z"/>
    <circle cx="1545" cy="490" r="18" fill="#542D22"/>
    <circle cx="1639" cy="491" r="18" fill="#542D22"/>
    <path fill="#F9D83E" stroke="#542D22" stroke-width="7" d="M1564 507Q1593 461 1615 530L1603 526L1588 554Z"/>
    <path fill="none" stroke="#542D22" stroke-width="7" d="M1565 508L1604 526M1521 588Q1540 635 1567 589M1501 641Q1524 676 1545 638"/>
    <path fill="#EAB768" stroke="#542D22" stroke-width="9" d="M1588 654L1621 548L1724 546L1696 654ZM1429 535L1447 521L1502 595L1508 615L1486 606Z"/>
    <path fill="#FFFBF3" stroke="#542D22" stroke-width="6" d="M1640 568L1646 545L1660 545Q1671 523 1683 545L1700 545L1695 567Z"/>
    <path fill="#65B9E7" stroke="#542D22" stroke-width="10" d="M1388 526Q1330 607 1380 596Q1364 620 1398 617C1406 655 1461 628 1453 607C1488 593 1464 552 1445 561L1432 570M1689 606C1708 575 1754 620 1715 638C1689 651 1672 624 1689 606Z"/>
  </g>
  <g id="lens">
    <path d="m751 359 20 24" fill="none" stroke="#542d22" stroke-width="10"/>
    <path d="m751 359 20 24" fill="none" stroke="#cc885b" stroke-width="5"/>
    <ellipse cx="742" cy="349" rx="18.5" ry="21" transform="rotate(-16 742 349)" fill="#d4ece2" fill-opacity=".82" stroke-width="4"/>
    <path d="M734 336q-7 5-7 12m12-14 3-1" fill="none" stroke="#fffbf3" stroke-width="3"/>
  </g>
</g>
<g id="pop">
  <g transform="translate(964 270) scale(0.393) translate(190 212.5) scale(1) translate(-1947 -514.5)">
    <path fill="#E84A32" stroke="#542D22" stroke-width="10" d="M1854 604Q1834 658 1820 635C1793 586 1751 721 1792 688L1814 664Q1843 687 1881 632ZM1943 630Q1995 643 2000 696C2011 733 2105 613 2051 630L2020 656Q1994 623 1967 613Z"/>
    <path fill="#E84A32" stroke="#542D22" stroke-width="11" d="M1814 556C1739 463 1852 351 1964 383C2053 411 2030 546 1981 611C1918 689 1797 657 1814 556Z"/>
    <path fill="none" stroke="#542D22" stroke-width="11" d="M1896 378C1940 293 1830 310 1849 350L1862 354M1996 357L2008 330M2023 371L2045 345M2043 390L2068 375"/>
    <path fill="#FFFBF3" stroke="#542D22" stroke-width="7" d="M1871 438C1866 393 1921 393 1926 433C1931 476 1873 480 1871 438ZM1936 418C1930 382 1978 369 1987 410C1996 454 1943 464 1936 418ZM1910 478Q1940 478 1970 462Q1954 554 1910 478Z"/>
    <circle cx="1916" cy="431" r="13" fill="#542D22"/>
    <circle cx="1975" cy="417" r="13" fill="#542D22"/>
  </g>
  <g id="parcel">
  <g transform="translate(964 270) scale(0.393) translate(190 212.5) scale(1) translate(-1947 -514.5)">
    <path fill="#EAB768" stroke="#542D22" stroke-width="9" d="M1952 484L2052 461L2121 477L2113 579L2015 607L1941 579Z"/>
    <path fill="none" stroke="#542D22" stroke-width="7" d="M1952 484L2020 510L2121 477M2020 510L2015 607"/>
    <path fill="#FFFBF3" stroke="#542D22" stroke-width="6" d="M1994 474L2026 467L2086 488L2083 520L2071 515L2056 525L2058 497Z"/>
  </g>
  </g>
  <g transform="translate(964 270) scale(0.393) translate(190 212.5) scale(1) translate(-1947 -514.5)">
    <path fill="#E84A32" stroke="#542D22" stroke-width="10" d="M1885 535Q1919 565 1961 550Q1995 542 1984 565Q2005 575 1974 589Q1913 595 1874 565"/>
  </g>
</g>
  `;

  window.createFactory = () => `<svg id="factory" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 680" role="img" aria-labelledby="factory-title factory-description">
    <title id="factory-title">The Caffeine factory</title>
    <desc id="factory-description">A hopper feeds coffee beans onto a moving conveyor. The beans roll past the crew and drop into a cup.</desc>
    <defs>
      <pattern id="factory-grille" width="9" height="9" patternUnits="userSpaceOnUse">
        <path d="M3 2v5" fill="none" stroke="#9c7055" stroke-width="1.8" stroke-linecap="round"/>
      </pattern>
      <pattern id="factory-hatch" width="10" height="10" patternUnits="userSpaceOnUse">
        <path d="m-2 6 8-8M2 12l10-10m-6 10 6-6" fill="none" stroke="#bd815c" stroke-width="1.4"/>
      </pattern>
      <pattern id="factory-grid" width="12" height="12" patternUnits="userSpaceOnUse">
        <path d="M0 12V0h12" fill="none" stroke="#90c6df" stroke-width="0.65"/>
      </pattern>
      <clipPath id="factory-room">
        <path d="M23 28Q23 20 34 20H1168Q1178 20 1178 30l-1 622q0 9-10 9H32q-10 0-10-10Z"/>
      </clipPath>
    </defs>

    <path d="M0 0h1200v680H0z" fill="#fffbf3"/>
    <g clip-path="url(#factory-room)">
      <g id="factory-scene" stroke="${ink}" stroke-linejoin="round" stroke-linecap="round">
        <path d="M0 0h1200v680H0z" fill="#f9ecd2" stroke="none"/>
        <path d="M0 520q599-5 1200 1v159H0z" fill="#edcf9d" stroke="none"/>
        <path d="M0 505h1200v18H0z" fill="#e5bb84" stroke="#c29062" stroke-width="1.6"/>
        <path d="M0 544q588-17 1200 0m-1200 59q594-25 1200 0M330 521l-76 159m222-159-24 159m273-159 24 159m124-159 77 159M190 521 44 680m968-159 145 159" fill="none" stroke="#c18b61" stroke-width="1.5" opacity=".62"/>
        <path d="M0 48q585-7 1200 0m0 12q-580-5-1200 0M0 232h58m-38 15h44m-37 15h32m1090-32h50m-39 15h39m-57 15h57M286 198h26m-9-8h36m109 28h29m405 30h26m-17 12h37m112-73h29m-34-12h27" fill="none" stroke="#c99f79" stroke-width="1.7"/>
        <path d="M34 27v481M1167 26v483" fill="none" stroke="#ddba8d" stroke-width="1.6"/>

        <!-- Daylight through the workshop windows. -->
        ${windowPane(133, 82, 145, 176)}
        ${windowPane(323, 107, 126, 151)}
        ${windowPane(744, 92, 138, 172)}
        ${windowPane(931, 88, 143, 177)}

        <!-- Copper ducts share a manifold above the main drive. -->
        <path d="M-15 147H70q25 0 25-28V60q0-17 19-17h349q24 0 24 23v57" fill="none" stroke-width="24"/>
        <path d="M-15 147H70q25 0 25-28V60q0-17 19-17h349q24 0 24 23v57" fill="none" stroke="#cf865d" stroke-width="18"/>
        <path d="M-10 142h78q20 0 20-23V61q0-24 24-24h216m21 0h113q31 0 31 29v39" fill="none" stroke="#f5c18f" stroke-width="2.6"/>
        <path d="M62 136h13v22H62zm21-51h23v11H83zm76-53h13v23h-13zm181 0h12v23h-12zm64 0h12v23h-12zm72 66h22v12h-22z" fill="#dfa576" stroke-width="2.4"/>
        <path d="M657 106V71q0-25 25-25h394q27 0 27 27v58q0 23 23 23h79" fill="none" stroke-width="22"/>
        <path d="M657 106V71q0-25 25-25h394q27 0 27 27v58q0 23 23 23h79" fill="none" stroke="#8ab6a0" stroke-width="16"/>
        <path d="M665 93V70q0-17 17-17h180m11 0h200q23 0 23 23v55q0 29 26 29h69" fill="none" stroke="#c8ddbe" stroke-width="2.4"/>
        <path d="M646 83h22v12h-22zm140-47h12v20h-12zm197 0h12v20h-12zm109 50h22v13h-22zm45 57h12v22h-12z" fill="#aac6aa" stroke-width="2.3"/>

        <!-- The hanging work lights and braided electrical leads. -->
        <path d="M291 21v107q0 14 15 14t15 15v20m576-157v109q0 12 14 12t14 16v20" fill="none" stroke="#925e47" stroke-width="2.5"/>
        <g fill="#d18c60" stroke-width="2.5">
          <path d="M314 172h15v12h-15zM296 189q8-9 16-8h19q10 1 16 8l9 13h-69z"/>
          <path d="M918 172h15v12h-15zM901 189q8-9 16-8h19q10 1 16 8l9 13h-69z"/>
        </g>
        <path d="M287 202h69q-11 9-34 9t-35-9m605 0h69q-11 9-34 9t-35-9" fill="#ffecb3" stroke-width="2"/>
        <path d="M302 218l-7 13m26-12v15m20-16 8 12m558-12-7 13m26-12v15m20-16 8 12" fill="none" stroke="#d69e68" stroke-width="1.8"/>

        <!-- The drive cabinet, flywheel and the two pressure gauges. -->
        <path d="M472 124q0-13 14-13h171q15 0 14 13l2 136H472z" fill="#d49a63" stroke-width="3.6"/>
        <path d="M481 174h183v86H481z" fill="#b97650" stroke="none"/>
        <path d="M491 127h154q9 0 9 9v39H483v-39q0-9 8-9z" fill="#f2d5a4" stroke-width="2.7"/>
        <path d="M489 186h165v61H489z" fill="#e2b67e" stroke-width="2.3"/>
        <path d="M495 191h153v48H495z" fill="url(#factory-grille)" stroke="none"/>
        <path d="M472 259h201v13H472z" fill="#f4cd91" stroke-width="3"/>
        ${dial(526, 148, 21, 39)}
        ${dial(613, 148, 21, -30)}
        <path d="M558 136h22v23h-22z" fill="#6da88d" stroke-width="2.1"/>
        <path d="m563 148 4 4 8-10" fill="none" stroke="#fffbf3" stroke-width="2.6"/>
        ${bolt(483, 121)} ${bolt(660, 121)} ${bolt(482, 253)} ${bolt(662, 253)}
        <path d="M669 215h20v-24h24v58h-44z" fill="#bd855d" stroke-width="3"/>
        <circle cx="706" cy="215" r="30" fill="#f3d6a6" stroke-width="3"/>
        ${gear(705, 215, 23, "#7bab91")}
        ${gear(734, 243, 14, "#dca36a")}
        <path d="M475 201h-17v20h17m183 43v23h26v-23" fill="#d89164" stroke-width="2.6"/>
        <path d="M684 283v66m-26-66v62" fill="none" stroke="#b88762" stroke-width="2.5"/>
        <path d="M681 128q-16-22-2-39 13-16 0-29" class="steam" fill="none" stroke="#bd9a7f" stroke-width="2.5"/>
        <path d="M689 116q-7-14 5-25 13-12 6-27" class="steam" fill="none" stroke="#bd9a7f" stroke-width="2.5"/>
        <path d="M1133 273q-9-17 3-28 13-12 2-26m14 43q-5-13 7-19 10-6 4-14" class="steam" fill="none" stroke="#c29776" stroke-width="2.4"/>

        <!-- Stock bins and tools tucked along the back wall. -->
        <path d="M909 284h54v65h-54z" fill="#e4b881" stroke-width="2.5"/>
        <path d="M915 290h42v53h-42z" fill="url(#factory-grille)" stroke="none"/>
        <path d="m922 300 6 13-1 18m15-33 5 11-4 14" fill="none" stroke-width="3"/>
        <path d="M1087 316h74v96h-74z" fill="#d99c6b" stroke-width="3"/>
        <path d="M1091 377h70v36h-70z" fill="#c1805a" stroke="none"/>
        <path d="M1080 316h89v10h-89z" fill="#f0ca8a" stroke-width="2.5"/>
        <path d="M1104 298h37l8 17h-52z" fill="#7dac96" stroke-width="2.7"/>
        <path d="M1117 298v-16h12v16" fill="#c6d9b5" stroke-width="2.5"/>
        ${dial(1125, 350, 17, -33)}

        <!-- The belt frame, braces and the rear edge of the bed. -->
        <path d="M72 573q86-13 189-4m683 9q100-14 197-3" stroke="#be946a" stroke-width="2" fill="none"/>
        <path d="M139 478h20l-9 87h-22zm901 0h19l18 86h-22z" fill="#ad7655" stroke-width="3"/>
        <path d="M158 485h25l-7 59q-1 8-10 8zm859 0h23l12 68q-12 0-16-10z" fill="#e1a970" stroke-width="2.8"/>
        <path d="M117 562h44l4 10h-52zm939 0h30l5 10h-42z" fill="#e1a970" stroke-width="2.8"/>
        <path d="M148 534h24m872 0h24" fill="none" stroke-width="2"/>
        ${bolt(151, 487)} ${bolt(1062, 543)}
        <path d="m89 433 31-20 967-1 27 22z" fill="#d7a369" stroke-width="3.3"/>
        <path d="M120 414h967l15 11H103Z" fill="#efc687" stroke="none"/>
        <path d="M122 419h964" stroke="#b27954" stroke-width="2"/>

        <!-- Cast. The outer groups keep scene-space transforms available to the tour. -->
        ${crew}

        <!-- The workpiece and the foreman's work order. -->
        <g id="ticket">
          <g transform="rotate(-7 247 385)">
            <path d="M204 346h112l-3 12q-13 8-1 14l-3 43q-14 7-1 15l-1 8H195l2-9q14-7 1-14l3-43q14-7 2-14z" fill="#ad7655" opacity=".3" stroke="none"/>
            <path d="M196 341h112l-1 13q-14 8-1 15l-3 40q-15 8-1 15l-1 9H189l1-9q15-7 1-15l3-40q14-8 1-15z" fill="#fff4cf" stroke-width="3"/>
            <path d="M206 352h91l-4 69h-92z" fill="none" stroke="#ca9972" stroke-width="1.5"/>
            <path d="M209 367h81m-84 33h85" fill="none" stroke="#d2a67e" stroke-width="1.3" stroke-dasharray="2 4"/>
            <g fill="${ink}" stroke="none">
              <text x="251" y="362" font-family="'JetBrains Mono', monospace" font-size="9" font-weight="700" letter-spacing="1.5" text-anchor="middle">WORKFLOW</text>
              <text x="249" y="390" font-family="'Bricolage Grotesque', sans-serif" font-size="16.5" font-weight="800" text-anchor="middle">Delivery</text>
              <text x="248" y="414" font-family="'JetBrains Mono', monospace" font-size="8.6" font-weight="600" text-anchor="middle">Caffeine</text>
            </g>
          </g>
        </g>

        <g transform="translate(0 36)">
        <!-- The front edge of the main conveyor. -->
        <path d="M115 431h971c40 0 41 60 2 60l-973 1c-42 0-42-61 0-61z" fill="#bb8159" stroke-width="4.2"/>
        <path d="M118 440h967c27 0 27 41 0 41H118c-27 0-27-41 0-41z" fill="#85543f" stroke-width="2.8"/>
        <path d="M116 435h970m-967 52h969" fill="none" stroke="#e8b67c" stroke-width="2.3"/>
        <g id="rollers">${rollerRow}</g>
        <path d="M110 492h978l-16 9H126z" fill="#9d6548" stroke-width="2.4"/>
        <path d="M199 475h757" fill="none" stroke="#d49c70" stroke-width="1.4" stroke-dasharray="5 14"/>

        </g>
        <!-- Operator controls in front of the bed. -->
        <path d="M643 414h42q9 0 9 9v22h-60v-22q0-9 9-9z" fill="#87b69c" stroke-width="3.2"/>
        <path d="M643 432h42" fill="none" stroke="#56836f" stroke-width="2.1"/>
        ${bolt(644, 439)} ${bolt(684, 439)}
        <ellipse cx="664" cy="419" rx="11" ry="4.5" fill="#557763" stroke-width="2.5"/>
        <g id="lever">
          <path d="m663 419 11-44" fill="none" stroke-width="7"/>
          <path d="m663 416 9-38" fill="none" stroke="#f6d393" stroke-width="2"/>
          <circle cx="675" cy="374" r="8.7" fill="#e85a3e" stroke-width="2.8"/>
          <path d="M671 371q2-2 5-2" fill="none" stroke="#ffd7a7" stroke-width="1.7"/>
        </g>
        <path d="M912 422h57v27h-57z" fill="#e6b877" stroke-width="3"/>
        <path d="M919 429h43v13h-43z" fill="url(#factory-hatch)" stroke-width="1.8"/>



        <!-- Foreground stock, spare rollers and paint marks on the floor. -->
        ${crate(34, 563, 1.12, "#e8ad73")}
        ${crate(71, 527, .78, "#eeb87d")}
        ${beanMachine}
        <circle cx="177" cy="624" r="14" fill="#e2a76b" stroke-width="2.7"/>
        <circle cx="177" cy="624" r="6" fill="#f3d5a4" stroke-width="2.2"/>
        <path d="m171 615 7-3m19 17 13 5m-177-9 10-2m113 24 23-2m881-8 33 4m37-3 12 1m-794-15 28-2m466 0 28 2" fill="none" stroke="#b98a62" stroke-width="1.8"/>
        <path d="m234 632 9-11h19l-9 11zm25 0 9-11h19l-9 11zm25 0 9-11h19l-9 11zm609 0-9-11h19l9 11zm25 0-9-11h19l9 11zm25 0-9-11h19l9 11z" fill="#e7bb7a" stroke="none"/>
      </g>
    </g>
    <path d="M23 28Q23 20 34 20H1168Q1178 20 1178 30l-1 622q0 9-10 9H32q-10 0-10-10Z" fill="none" stroke="#8b5f47" stroke-width="2.5" stroke-linecap="round"/>
  </svg>`;
})();
