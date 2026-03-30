addMdToPage(`
  ## Medelinkomst per län, år 2022
  * Vi vet medelinkomsterna *per kommun* år 2022 (från MongoDB, **incomeByKommun**), men kan vi ta reda på medelinkomsten *per län*?
  * För att kunna göra detta behöver vi veta vilka kommuner som ingår i ett län. Denna info har vi (från MySQL, **geoInfo**).
  * Men vi behöver även veta hur många som bor i varje kommun... eller?
  * Vid en första anblick ser det svårt ut at lösa detta, med den data vi har tillgång till! Men *om vi utgår ifrån att de som är berättigade att rösta i varje kommun är ungefär lika många procent i alla kommuner inom ett län*, så kan vi räkna ut hur många procent av befolkningen i ett län som bor i en viss stad. Och vet vi detta kan vi sedan räkna ut en medelinkomst för varje län!
  * Vi behöver kombinera data från 3 datakällor! (Se källkoden i **mean-income-by-county-2022.js** för hur vi gör detta.)
  * *Data matchar inte alltid perfekt mellan olika datakällor:* När vi håller på att kombinera datakällorna märker vi att kommunerna Järfälla, Salem, Solna, Sundbyberg och Tyresö saknas i **geoInfo** (vår källa för vilka kommuner som ingår i respektive län) men vi kan enkelt lägga till dessa i Stockholms län manuellt!
  * Hade vi inte kunnat hitta den här datan - medelinkomst per län - enklare? Jo, sannolikt kan vi be SCB:s webbgränssnitt att summera datan från deras undersökningen som vi hämtat datan på kommunnivå från på länsnivå istället! (Och hämtat den därifrån för att lägga in en egen databas.)
  * MEN: Vad vi övar på är att kunna kombinera data från olika källor, se vilka problem som kan uppkomma och hur man genom att använda datan på ett smart sätt kan transformera den och få åt ut uppgifter som kräver att vi arbetar aktivt med problemlösning kring att omvandla datan!
`);

// Notera:
// När du är klar med ett skript/en sida - ta bort dina console.logs/console.table-loggar etc.
// Vi har behållit dem här så att du kan se vad som händer under våra datatransformationer
// i webbläsarens konsol!

// Hämta röstberättigade per kommun
dbQuery.use('riksdagsval-neo4j');
let municipalities =
  (await dbQuery('MATCH (n:EligibleToVote) RETURN n'))
    // Behåll bara kommunnamnen och antalet röstberättigade
    .map(x => ({ name: x.kommun, count: x.roster2022 }));

// Hämta kommuner per län
dbQuery.use('geo-mysql');
let counties = (await dbQuery(`
  SELECT county, GROUP_CONCAT(DISTINCT municipality) AS municipalities
  FROM geoData GROUP BY county
`))
  // MySQL returnerar en GROUP_CONCAT som en sträng -> dela upp värdet till en array
  .map(x => ({ ...x, municipalities: x.municipalities.split(',') }));

// Hämta medelinkomsten per kommun
dbQuery.use('kommun-info-mongodb');
let meanIncomes = (await dbQuery.collection('incomeByKommun').find({ kon: 'totalt' }))
  // Behåll bara kommunnamnet och medelinkomsten för 2022
  .map(x => ({ municipality: x.kommun, meanIncome: x.medelInkomst2022 }));

// Eftersom datan kommer från 3 olika källor/dataset vill vi kontrollera att
// vi har samma uppsättning kommuner i alla - om inte behöver vi fixa avvikelser
let fromNeo4j = municipalities.map(x => x.name); // length 290
let fromMySQL = counties.flatMap(x => x.municipalities); // length 285!
let fromMongo = meanIncomes.map(x => x.municipality); // length 290
console.log({ fromNeo4j, fromMySQL, fromMongo });

// Vilka kommuner saknas i datan i counties (från MySQL)?
let notInMySQL = fromNeo4j.filter(x => !fromMySQL.includes(x));
console.log('Följande kommuner finns inte i MySQL', notInMySQL);

// Det här är en märklig avvikelse, men ganska enkel att fixa för våra syften här,
// även om vi inte har skrivåtkomst till databasen:
// Alla dessa kommuner tillhör Stockholms län.
// Vi lägger helt enkelt till dem i variabeln counties!
counties.find(x => x.county == 'Stockholm').municipalities.push(...notInMySQL);
console.log('Fixat! Lade till kommunerna i vår data!');

// Låt oss ersätta kommunnamnen med den fullständiga infon om dem från municipalities,
// en typ av join liknande "sub selects" i SQL, och kallas "populate" i MongoDB
// (ej att förväxla med engelskans "population" = befolkning)
// + direkt efter detta lägger vi till det totala antalet (röstberättigade) för varje län!
counties = counties.map(c => ({
  ...c,
  municipalities: c.municipalities.map(cm => municipalities.find(m => m.name == cm))
})).map(c => ({ ...c, count: s.sum(c.municipalities.map(m => m.count)) }));
console.table(counties);

// Nu kan vi beräkna hur stor procentandel av befolkningen i ett län
// som bor i varje kommun och även koppla ihop medelinkomsten för varje kommun

// VIKTIGT: Vi använder forEach istället för map här eftersom map hade
// skapat nya objekt men forEach bara modifierar dem (lägger till egenskaper)
// Fördelen är att vi redan har dessa objekt i arrayerna av kommuner
// för varje län, i counties-arrayen. Det är referenser till samma objekt som finns
// i municipalities-arrayen. Så när vi uppdaterar objekten uppdateras de
// även i counties-variabeln!
// Se: https://wesbos.com/javascript/08-data-types/object-references-vs-values

municipalities.forEach(m => {
  m.percentage = m.count * 100 / counties.find(c => c.municipalities.includes(m)).count;
  m.meanIncome = meanIncomes.find(mi => mi.municipality == m.name).meanIncome;
});
console.table(municipalities);

// Nu kan vi äntligen beräkna ett *viktat* medelvärde av inkomsten per län
// (viktat efter varje kommuns andel av länets befolkning)
// genom att summera procentandelen av länets befolkning x kommunens medelinkomst
// för alla kommuner inom ett län
counties = counties.map(c => ({
  ...c,
  meanIncome: s.sum(c.municipalities.map(m => m.meanIncome * m.percentage)) / 100
}));

// Låt oss skapa en ny variabel med bara länsnamnet och medelinkomsten
// och sortera den med den högsta medelinkomsten först (fallande)
let meanIncomeByCounty = counties
  .map(({ county, meanIncome }) => ({ county, meanIncome }))
  .toSorted((a, b) => b.meanIncome - a.meanIncome);

// och behåll en version sorterad stigande för diagrammet
let meanIncomeForChart = meanIncomeByCounty
  .toSorted((a, b) => a.meanIncome - b.meanIncome);

// Visa den slutgiltiga datan som ett stapeldiagram
drawGoogleChart({
  type: 'ColumnChart',
  data: makeChartFriendly(meanIncomeForChart, 'Län', 'TSEK'),
  options: {
    height: 500,
    vAxis: {
      minValue: 0
    },
    chartArea: { left: 50, right: 0 },
    title: `Medelårsinkomst i Sverige 2022 (TSEK) per län`
  }
});

// Visa den slutgiltiga datan som en tabell!
tableFromData({ data: meanIncomeByCounty, columnNames: ['Län', 'Medelårsinkomst 2022 (TSEK)'] });