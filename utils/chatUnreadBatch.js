'use strict';
// Batch unread counters without caching any private chat data. Conversation ids
// already come from the authenticated user's list. Aggregation does not cast
// strings automatically, so the caller supplies the authenticated ObjectId.
const BATCH_SIZE=100;
function unreadPipeline(conversations,userId,clearedAtFor,now){
  return [
    {$match:{
      $and:[
        {$or:conversations.map(c=>{
          const clearedAt=clearedAtFor(c,userId);
          return {conversation:c._id,...(clearedAt?{createdAt:{$gt:clearedAt}}:{})};
        })},
        {$or:[{expiresAt:null},{expiresAt:{$gt:now}}]}
      ],
      readBy:{$nin:[userId]},sender:{$ne:userId},deletedBy:{$nin:[userId]}
    }},
    {$group:{_id:'$conversation',count:{$sum:1}}}
  ];
}
async function batchUnread(Message,conversations,userId,clearedAtFor,now=new Date()){
  const counts=new Map();
  // Serial batches bound DB concurrency and expression size even for a long inbox.
  for(let i=0;i<conversations.length;i+=BATCH_SIZE){
    const batch=conversations.slice(i,i+BATCH_SIZE);
    const rows=await Message.aggregate(unreadPipeline(batch,userId,clearedAtFor,now));
    for(const row of rows)counts.set(String(row._id),row.count);
  }
  return counts;
}
module.exports={BATCH_SIZE,unreadPipeline,batchUnread};
