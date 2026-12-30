// Run once in staging and then production with the normal database environment.
// No data deletion and no retroactive price history fabrication.
require('dotenv').config();
const connect=require('../config/db');
const mongoose=require('mongoose');
async function main(){
 await connect();
 await require('../models/promoCampaignModel').createIndexes();
 await require('../models/notificationModel').createIndexes();
 console.log('Promo campaign and notice indexes ready.');
 await mongoose.disconnect();
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
